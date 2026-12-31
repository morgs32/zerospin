import { validOriginalAccess } from '@zerospin/core/actor/ActorAccessSchema';
import { encodeCommandOutcomeColumns } from '@zerospin/core/contracts/commandOutcomeColumns';
import type { IDb } from '@zerospin/core/drizzle/types';
import { makeZerospinError } from '@zerospin/error';
import { eq, gt, sql } from 'drizzle-orm';
import * as Schema from 'effect/Schema';
import { isEqual } from 'es-toolkit';

import { encodeHistoryOutcomeRow } from '../actorCommandHistory/historyOutcomeRow.js';
import { historySubmission } from '../actorCommandHistory/historySubmission.js';
import { encodeSettlementColumns } from '../commandOperations/settlementStorage.js';
import {
  EvaluatedServiceCommandSchema,
  type IEvaluatedServiceCommand,
} from '../ServiceVersionChain/evaluatedServiceCommand.js';

import { readServiceCommandOccurrence } from './readServiceCommandOccurrence.js';
import { serviceChainDbConfig } from './serviceChainDbConfig.js';

/**
 * ServiceChain acknowledges executeCommandOutbox here. ServiceVersionChain
 * retains complete release output independently of this original outcome.
 *
 * 1. Check the single reply against the admitted command.
 * 2. Resolve retries and require the next finalized position.
 * 3. Validate the result and operation order.
 * 4. Advance the prefix and enqueue outgoing work together.
 */
export function recordOriginalCommandOutcomeTx(
  db: IDb,
  indices: readonly number[],
  evaluatedCommands: readonly IEvaluatedServiceCommand[],
  key: { serviceName: string },
) {
  // 1 — Compare the entire input, including provenance. A matching position
  // alone cannot authorize work from another command.
  const decodedEvaluatedCommands = Schema.decodeUnknownSync(
    Schema.Array(Schema.toType(EvaluatedServiceCommandSchema)),
  )(evaluatedCommands, { onExcessProperty: 'error' });
  const command = decodedEvaluatedCommands[0];
  if (
    indices.length !== 1 ||
    decodedEvaluatedCommands.length !== 1 ||
    command === undefined ||
    command.origin === 'subscription'
  ) {
    throw makeZerospinError('service-original-receipt-invalid');
  }
  db.transaction(tx => {
    const { commands, externalOperationOutbox, commandOperationOutbox } =
      serviceChainDbConfig.schema;
    const row = tx
      .select()
      .from(commands)
      .where(eq(commands.serviceIndex, indices[0]!))
      .get();
    if (
      row === undefined ||
      row.serviceIndex !== command.serviceIndex ||
      row.id !== command.id
    ) {
      throw makeZerospinError('service-original-receipt-identity-mismatch');
    }
    const input = readServiceCommandOccurrence(row, key);
    if (input.origin === 'subscription') {
      throw makeZerospinError('service-original-receipt-identity-mismatch');
    }
    const {
      outcome: originalOutcome,
      actorAccess: originalAccess,
      ...admittedInput
    } = input;
    const {
      actorAccess,
      outcome: _evaluatedOutcome,
      operations: _operations,
      dispositionChainHash: _dispositionChainHash,
      ...evaluatedInput
    } = command;
    if (!isEqual(admittedInput, evaluatedInput)) {
      throw makeZerospinError('service-original-receipt-identity-mismatch');
    }

    // 2 — Delivery may already have consumed pending work. Recreating it
    // on an equal outcome could dispatch the same operation twice.
    if (originalOutcome !== null) {
      if (
        !isEqual(originalOutcome, command.outcome) ||
        !isEqual(originalAccess, actorAccess)
      ) {
        throw makeZerospinError('service-original-output-mismatch');
      }
      return;
    }
    const finalizedThrough =
      tx.select().from(serviceChainDbConfig.schema.finalizedPosition).get()
        ?.lastIndex ?? 0;
    if (command.serviceIndex !== finalizedThrough + 1) {
      throw makeZerospinError('service-original-predecessor-pending');
    }

    // 3 — A rejected command cannot emit work. Successful operations keep
    // their authored positions across model writes and deliveries.
    if (!validOriginalAccess(command)) {
      throw makeZerospinError('service-original-output-invalid');
    }
    if (command.outcome._tag === 'Failure' && command.operations.length !== 0) {
      throw makeZerospinError('service-original-output-invalid');
    }
    let previous = -1;
    for (const operation of command.operations) {
      if (
        !Number.isSafeInteger(operation.operationIndex) ||
        operation.operationIndex <= previous
      ) {
        throw makeZerospinError('service-original-operation-index-invalid');
      }
      previous = operation.operationIndex;
      if (operation.operationName === 'command') {
        const binding = operation.command.continuation;
        if (
          binding !== undefined &&
          (binding.ownerVersion !== command.serviceVersion ||
            binding.declaration.commandName !== command.commandName)
        ) {
          throw makeZerospinError('command-continuation-unregistered');
        }
      }
    }

    // 4 — Replay can see this outcome as soon as the transaction commits.
    // The command and external queues must then own every pending operation.
    const fields = serviceChainDbConfig.tables.commands.codec.fields;
    tx.update(commands)
      .set({
        actorAccess: Schema.encodeSync(fields.actorAccess)(actorAccess ?? null),
        ...encodeCommandOutcomeColumns(command.outcome),
      })
      .where(eq(commands.serviceIndex, command.serviceIndex))
      .run();
    // Finishing the blocking original releases contiguous subscription
    // updates to independent replay without calling an original receiver.
    let through = command.serviceIndex;
    const following = tx
      .select({ index: commands.serviceIndex, origin: commands.origin })
      .from(commands)
      .where(gt(commands.serviceIndex, through))
      .orderBy(commands.serviceIndex)
      .all();
    for (const row of following) {
      if (row.index !== through + 1 || row.origin !== 'subscription') break;
      through = row.index;
    }
    tx.insert(serviceChainDbConfig.schema.finalizedPosition)
      .values({
        singleton: 1,
        lastIndex: through,
        compactedThroughIndex: 0,
      })
      .onConflictDoUpdate({
        target: serviceChainDbConfig.schema.finalizedPosition.singleton,
        set: { lastIndex: through },
      })
      .run();
    // The root log can compact before private delivery. Freeze the complete row
    // in this transaction, including an original failure with no operations.
    if ('actorName' in command && command.origin !== 'initialization') {
      tx.insert(serviceChainDbConfig.schema.actorCommandOutbox)
        .values(
          Schema.encodeSync(
            serviceChainDbConfig.tables.actorCommandOutbox.codec,
          )(
            encodeHistoryOutcomeRow({
              sourceIndex: command.serviceIndex,
              identity: Schema.decodeUnknownSync(Schema.JsonObject)(
                command.claims.identity,
              ),
              command: {
                ...historySubmission(command),
                serviceIndex: command.serviceIndex,
                serviceVersion: command.serviceVersion,
              },
            }),
          ),
        )
        .run();
    }
    for (const operation of command.operations) {
      if (operation.operationName === 'command') {
        tx.insert(commandOperationOutbox)
          .values(
            Schema.encodeSync(
              serviceChainDbConfig.tables.commandOperationOutbox.codec,
            )({
              serviceVersion: input.serviceVersion,
              serviceIndex: command.serviceIndex,
              operationIndex: operation.operationIndex,
              parentCommandId: command.id,
              command: operation.command,
              continuation: operation.continuation ?? null,
              ...encodeSettlementColumns(null),
            }),
          )
          .run();
        continue;
      }
      if (operation.operationName !== 'external') continue;
      const {
        operationIndex,
        externalContractName,
        externalContractVersion,
        payload,
      } = operation;
      const { enqueueIndex } = tx
        .insert(serviceChainDbConfig.schema.externalInvocationProgress)
        .values({
          serviceVersion: input.serviceVersion,
          lastEnqueueIndex: 1,
          acknowledgedEnqueueIndex: 0,
        })
        .onConflictDoUpdate({
          target:
            serviceChainDbConfig.schema.externalInvocationProgress
              .serviceVersion,
          set: {
            lastEnqueueIndex: sql`${serviceChainDbConfig.schema.externalInvocationProgress.lastEnqueueIndex} + 1`,
          },
        })
        .returning({
          enqueueIndex:
            serviceChainDbConfig.schema.externalInvocationProgress
              .lastEnqueueIndex,
        })
        .get();
      const pending = {
        parentCommandId: command.id,
        operationIndex,
        externalContractName,
        externalContractVersion,
        serviceVersion: input.serviceVersion,
        parentServiceIndex: input.serviceIndex,
        enqueueIndex,
      };
      if (operation.continuation !== undefined) {
        tx.insert(serviceChainDbConfig.schema.pendingExternalOperations)
          .values(pending)
          .run();
      }
      tx.insert(externalOperationOutbox)
        .values(
          Schema.encodeSync(
            serviceChainDbConfig.tables.externalOperationOutbox.codec,
          )({
            ...pending,
            payload,
          }),
        )
        .run();
    }
  });
}
