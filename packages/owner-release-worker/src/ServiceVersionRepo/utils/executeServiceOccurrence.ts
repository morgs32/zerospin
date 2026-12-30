import { UnrecordedFact } from '@zerospin/core/actor/Unrecorded';
import { checkActorWrites } from '@zerospin/core/contracts/checkActorWrites';
import { commandRefusalCodes } from '@zerospin/core/contracts/commandRefusalCodes';
import { DownAdapterRefused } from '@zerospin/core/contracts/DownAdapterRefused';
import { encodeBusinessFailure } from '@zerospin/core/contracts/failureCodec';
import { makeContractReadDb } from '@zerospin/core/contracts/make/makeContractReadDb';
import { withCommandEvaluationClock } from '@zerospin/core/contracts/withCommandEvaluationClock';
import { withSavepoint } from '@zerospin/core/drizzle/withSavepoint';
import { resolveModels } from '@zerospin/core/models/selectionModels';
import {
  encodeError,
  isZerospinError,
  makeZerospinError,
  mapParseError,
  PublicFailureSchema,
} from '@zerospin/error';
import { makeFn } from '@zerospin/logger';
import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Schema from 'effect/Schema';

import { applyServiceOutputTx } from './applyServiceOutputTx.js';
import { evaluateServiceCommand } from './evaluateServiceCommand.js';
import { prepareServiceOutput } from './prepareServiceOutput.js';
import type { readServiceOccurrenceTx } from './readServiceOccurrenceTx.js';
import { resolveServiceExecution } from './resolveServiceExecution.js';

/**
 * ServiceVersionRepo evaluates one command inside the materialization transaction.
 * The business savepoint covers both the contract and its extension.
 *
 * 1. Honor a recorded payload failure.
 * 2. Resolve the contract and apply its ordered output.
 * 3. Run the eligible extension on the resulting state.
 * 4. Classify the result after the savepoint closes.
 */
export const executeServiceOccurrence = makeFn(
  'ServiceVersionRepo.executeServiceOccurrence',
)(function* (
  tx: Parameters<typeof readServiceOccurrenceTx>[0],
  occurrence: NonNullable<
    Effect.Success<ReturnType<typeof readServiceOccurrenceTx>>
  >,
  executionRelease: Parameters<typeof resolveServiceExecution>[1],
  mode: 'original' | 'replay',
  preparedReplayInput?: Parameters<typeof resolveServiceExecution>[2],
  originalActorClaims?: Readonly<Record<string, unknown>>,
) {
  const { command } = occurrence;

  // 1 — A continuation mapper can fail before producing input. Its saved
  // failure determines this command without invoking the contract.
  if (command.payload === null) {
    if (command.payloadFailure === undefined) {
      return yield* makeZerospinError(
        'service-command-payload-failure-missing',
      );
    }
    return { kind: 'failure' as const, failure: command.payloadFailure };
  }
  let executionContract:
    | Effect.Success<
        ReturnType<typeof resolveServiceExecution>
      >['executionContract']
    | undefined;

  // 2 — Guard and program reads share the command transaction and clock.
  // Only prepared model operations change resources here.
  const exit = yield* withSavepoint({
    tx,
    program: ({ tx: commandTx }) =>
      Effect.gen(function* () {
        const execution = yield* resolveServiceExecution(
          command,
          executionRelease,
          preparedReplayInput,
          originalActorClaims,
        );
        executionContract = execution.executionContract;
        const evaluated = yield* evaluateServiceCommand(
          commandTx,
          command,
          executionRelease,
          execution,
        );
        const output = yield* prepareServiceOutput(
          evaluated.operations,
          occurrence,
          executionRelease,
          mode,
        );
        const shared = {
          db: commandTx,
          selection: evaluated.selection,
          operations: evaluated.operations,
        };
        yield* checkActorWrites({ ...shared, phase: 'before' });
        const { operations } = yield* applyServiceOutputTx(
          commandTx,
          output,
          occurrence,
        );
        yield* checkActorWrites({ ...shared, phase: 'after' });

        // 3 — The trusted extension can now move rows outside the selection.
        // Replay cannot add an extension absent from the source.
        const extension = executionRelease.extensions[command.commandName];
        if (
          extension &&
          (mode === 'original' || execution.sourceHasExtension)
        ) {
          if (extension.source !== execution.executionContract) {
            return yield* makeZerospinError(
              'contract-extension-source-mismatch',
            );
          }
          const extensionOperations = yield* extension.evaluate({
            commandId: command.id,
            payload: execution.invocation.payload,
            db: makeContractReadDb({
              db: commandTx,
              ...resolveModels(executionRelease),
            }),
          });
          const extensionOutput = yield* prepareServiceOutput(
            extensionOperations,
            occurrence,
            executionRelease,
            mode,
            evaluated.operations.length,
          );
          const appliedExtension = yield* applyServiceOutputTx(
            commandTx,
            extensionOutput,
            occurrence,
          );
          operations.push(...appliedExtension.operations);
        }
        return { result: evaluated.encodedResult, operations };
      }).pipe(Effect.scoped, program =>
        withCommandEvaluationClock(program, occurrence.finalizedAt),
      ),
  }).pipe(Effect.exit);

  // 4 — Propagate infrastructure failures to abort the entire transaction.
  // A supported refusal can advance progress after all writes roll back.
  if (Exit.isSuccess(exit)) {
    return { kind: 'success' as const, ...exit.value };
  }
  const reason = exit.cause.reasons[0];
  if (exit.cause.reasons.length !== 1 || reason === undefined) {
    return yield* Effect.failCause(exit.cause);
  }
  // Adapter failures, including suspension, abort materialization.
  let failure =
    mode === 'replay' &&
    Cause.isDieReason(reason) &&
    reason.defect instanceof UnrecordedFact
      ? makeZerospinError('service-contract-unsupported')
      : executionContract !== undefined &&
          Cause.isDieReason(reason) &&
          Cause.isAsyncFiberError(reason.defect)
        ? makeZerospinError({
            code: 'program-must-be-synchronous',
            message:
              'Programs and their capabilities must complete synchronously',
          })
        : Cause.isFailReason(reason)
          ? reason.error
          : undefined;
  if (failure === undefined) return yield* Effect.failCause(exit.cause);
  // Source provenance and input were checked before a local support refusal.
  if (failure === DownAdapterRefused) {
    if (mode !== 'replay' || executionContract !== undefined) {
      return yield* makeZerospinError('contract-down-adapter-refused');
    }
    failure = makeZerospinError('service-contract-unsupported');
  }
  const unsupportedReplayCommand =
    mode === 'replay' && failure.code === 'service-contract-unsupported';
  // A required subscription update cannot be skipped. A replay for a
  // different publisher still records that this release lacks support.
  if (
    command.kind === 'actor' &&
    command.origin === 'selection' &&
    !unsupportedReplayCommand
  ) {
    return yield* Effect.failCause(exit.cause);
  }
  if (
    mode === 'replay' &&
    executionContract === undefined &&
    !unsupportedReplayCommand
  ) {
    return yield* Effect.failCause(exit.cause);
  }
  if (
    !('scope' in failure) &&
    !unsupportedReplayCommand &&
    ![
      'contract-program-result-invalid',
      'contract-result-encode-failed',
      'contract-result-encoding-invalid',
      'program-must-be-synchronous',
      'contract-guard-result-invalid',
      ...commandRefusalCodes,
      'contract-payload-version-unsupported',
      'service-contract-unsupported',
      'service-contract-lineage-unsupported',
    ].includes(failure.code)
  ) {
    return yield* Effect.failCause(exit.cause);
  }
  if ('scope' in failure && executionContract === undefined) {
    return yield* Effect.failCause(exit.cause);
  }
  const decodedFailure = yield* Schema.decodeUnknownEffect(PublicFailureSchema)(
    'scope' in failure && executionContract !== undefined
      ? yield* encodeBusinessFailure(executionContract, failure)
      : isZerospinError(failure) && 'cause' in failure
        ? yield* encodeError(failure)
        : failure,
  ).pipe(
    mapParseError({
      code: 'command-failure-invalid',
      prefix: 'Invalid failure',
    }),
  );
  return { kind: 'failure' as const, failure: decodedFailure };
});
