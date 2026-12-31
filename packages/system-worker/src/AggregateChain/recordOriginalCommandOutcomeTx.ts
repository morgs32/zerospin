import { validOriginalAccess } from '@zerospin/core/actor/ActorAccessSchema';
import { encodeCommandOutcomeColumns } from '@zerospin/core/contracts/commandOutcomeColumns';
import type { IDb } from '@zerospin/core/drizzle/types';
import { makeZerospinError } from '@zerospin/error';
import { eq, gt, sql } from 'drizzle-orm';
import * as Schema from 'effect/Schema';
import { isEqual } from 'es-toolkit';

import { encodeHistoryOutcomeRow } from '../actorCommandHistory/historyOutcomeRow.js';
import { historySubmission } from '../actorCommandHistory/historySubmission.js';
import {
  EvaluatedAggregateCommandSchema,
  type IEvaluatedAggregateCommand,
} from '../AggregateVersionChain/evaluatedAggregateCommand.js';
import { encodeSettlementColumns } from '../commandOperations/settlementStorage.js';

import { aggregateChainDbConfig } from './aggregateChainDbConfig.js';
import { readAdmittedAggregateCommand } from './readAdmittedAggregateCommand.js';

/**
 * AggregateChain acknowledges finalizeCommandOutbox here. AggregateVersionChain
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
  evaluatedCommands: readonly IEvaluatedAggregateCommand[],
  key: { aggregateId: string; aggregateName: string },
) {
  // 1 — Compare the entire input, including provenance. A matching position
  // alone cannot authorize work from another command.
  const decodedEvaluatedCommands = Schema.decodeUnknownSync(
    Schema.Array(Schema.toType(EvaluatedAggregateCommandSchema)),
  )(evaluatedCommands, { onExcessProperty: 'error' });
  const command = decodedEvaluatedCommands[0];
  if (
    indices.length !== 1 ||
    decodedEvaluatedCommands.length !== 1 ||
    command === undefined ||
    command.origin === 'subscription'
  ) {
    throw makeZerospinError('aggregate-original-receipt-invalid');
  }
  db.transaction(tx => {
    const { commands, externalOperationOutbox, commandOperationOutbox } =
      aggregateChainDbConfig.schema;
    const progress = tx
      .select()
      .from(aggregateChainDbConfig.schema.commandProgress)
      .where(eq(aggregateChainDbConfig.schema.commandProgress.singleton, 1))
      .get();
    if (progress === undefined) {
      throw makeZerospinError('aggregate-command-progress-missing');
    }
    const row = tx
      .select()
      .from(commands)
      .where(eq(commands.aggregateIndex, indices[0]!))
      .get();
    if (
      row === undefined ||
      row.aggregateIndex !== command.aggregateIndex ||
      row.id !== command.id
    ) {
      throw makeZerospinError('aggregate-original-receipt-identity-mismatch');
    }
    const input = readAdmittedAggregateCommand(row, key);
    if (input.origin === 'subscription') {
      throw makeZerospinError('aggregate-original-receipt-identity-mismatch');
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
      throw makeZerospinError('aggregate-original-receipt-identity-mismatch');
    }

    // 2 — Delivery may already have consumed pending work. Recreating it
    // on an equal outcome could dispatch the same operation twice.
    if (originalOutcome !== null) {
      if (
        !isEqual(originalOutcome, command.outcome) ||
        !isEqual(originalAccess, actorAccess)
      ) {
        throw makeZerospinError('aggregate-original-output-mismatch');
      }
      return;
    }
    if (progress.finalizedThroughIndex !== command.aggregateIndex - 1) {
      throw makeZerospinError('aggregate-original-predecessor-pending');
    }

    // 3 — A rejected command cannot emit work. Successful operations keep
    // their authored positions across model writes and deliveries.
    if (!validOriginalAccess(command)) {
      throw makeZerospinError('aggregate-original-output-invalid');
    }
    if (command.outcome._tag === 'Failure' && command.operations.length !== 0) {
      throw makeZerospinError('aggregate-original-output-invalid');
    }
    let previous = -1;
    for (const operation of command.operations) {
      if (
        !Number.isSafeInteger(operation.operationIndex) ||
        operation.operationIndex <= previous
      ) {
        throw makeZerospinError('aggregate-original-operation-index-invalid');
      }
      previous = operation.operationIndex;
      if (operation.operationName === 'command') {
        const binding = operation.command.continuation;
        if (
          binding !== undefined &&
          (binding.ownerVersion !== command.aggregateVersion ||
            binding.declaration.commandName !== command.commandName)
        ) {
          throw makeZerospinError('command-continuation-unregistered');
        }
      }
    }

    // 4 — Replay can see this outcome as soon as the transaction commits.
    // The command and external queues must then own every pending operation.
    const fields = aggregateChainDbConfig.tables.commands.codec.fields;
    tx.update(commands)
      .set({
        actorAccess: Schema.encodeSync(fields.actorAccess)(actorAccess ?? null),
        ...encodeCommandOutcomeColumns(command.outcome),
      })
      .where(eq(commands.aggregateIndex, command.aggregateIndex))
      .run();
    // Finishing the blocking original releases contiguous subscription
    // updates to independent replay without calling an original receiver.
    let through = command.aggregateIndex;
    const following = tx
      .select({ index: commands.aggregateIndex, origin: commands.origin })
      .from(commands)
      .where(gt(commands.aggregateIndex, through))
      .orderBy(commands.aggregateIndex)
      .all();
    for (const row of following) {
      if (row.index !== through + 1 || row.origin !== 'subscription') break;
      through = row.index;
    }
    tx.update(aggregateChainDbConfig.schema.commandProgress)
      .set({ finalizedThroughIndex: through })
      .where(eq(aggregateChainDbConfig.schema.commandProgress.singleton, 1))
      .run();
    // The root log can compact before private delivery. Freeze the complete row
    // in this transaction, including an original failure with no operations.
    if ('actorName' in command && command.origin !== 'initialization') {
      tx.insert(aggregateChainDbConfig.schema.actorCommandOutbox)
        .values(
          Schema.encodeSync(
            aggregateChainDbConfig.tables.actorCommandOutbox.codec,
          )(
            encodeHistoryOutcomeRow({
              sourceIndex: command.aggregateIndex,
              identity: Schema.decodeUnknownSync(Schema.JsonObject)(
                command.claims.identity,
              ),
              command: {
                ...historySubmission(command),
                aggregateIndex: command.aggregateIndex,
                aggregateVersion: command.aggregateVersion,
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
              aggregateChainDbConfig.tables.commandOperationOutbox.codec,
            )({
              aggregateIndex: command.aggregateIndex,
              aggregateVersion: input.aggregateVersion,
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
        .insert(aggregateChainDbConfig.schema.externalInvocationProgress)
        .values({
          aggregateVersion: input.aggregateVersion,
          lastEnqueueIndex: 1,
          acknowledgedEnqueueIndex: 0,
        })
        .onConflictDoUpdate({
          target:
            aggregateChainDbConfig.schema.externalInvocationProgress
              .aggregateVersion,
          set: {
            lastEnqueueIndex: sql`${aggregateChainDbConfig.schema.externalInvocationProgress.lastEnqueueIndex} + 1`,
          },
        })
        .returning({
          enqueueIndex:
            aggregateChainDbConfig.schema.externalInvocationProgress
              .lastEnqueueIndex,
        })
        .get();
      const pending = {
        parentCommandId: command.id,
        operationIndex,
        externalContractName,
        externalContractVersion,
        aggregateVersion: input.aggregateVersion,
        parentAggregateIndex: input.aggregateIndex,
        enqueueIndex,
      };
      if (operation.continuation !== undefined) {
        tx.insert(aggregateChainDbConfig.schema.pendingExternalOperations)
          .values(pending)
          .run();
      }
      tx.insert(externalOperationOutbox)
        .values(
          Schema.encodeSync(
            aggregateChainDbConfig.tables.externalOperationOutbox.codec,
          )({
            ...pending,
            payload,
          }),
        )
        .run();
    }
  });
}
