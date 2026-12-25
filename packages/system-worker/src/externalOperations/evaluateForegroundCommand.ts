import type { ICommandOutcome } from '@zerospin/core/contracts/CommandOutcomeSchema';
import type { IExternalOperationPosition } from '@zerospin/core/contracts/CommandSchema';
import {
  makeZerospinError,
  prettyUnknownFailure,
  type IZerospinError,
} from '@zerospin/error';
import * as Effect from 'effect/Effect';

import type { IEvaluatedAggregateOperation } from '../AggregateVersionChain/evaluatedAggregateCommand.js';
import type { IEvaluatedServiceOperation } from '../ServiceVersionChain/evaluatedServiceCommand.js';

import type { IInvocationInspection } from './invocationStorage.js';

/**
 * A direct command caller waits for the external descendants of its own operation
 * tree. The owning Chains and VersionRepos retain their work independently of this
 * wait.
 *
 * 1. Evaluate the parent and follow external children.
 * 2. Bind the wait to the caller's lifetime.
 */
export function evaluateForegroundCommand<C, E, R, SE, SR>(
  command: C,
  evaluate: (command: C) => Effect.Effect<
    {
      id: `cmd_${string}`;
      outcome: ICommandOutcome;
      operations: readonly (
        | IEvaluatedAggregateOperation
        | IEvaluatedServiceOperation
      )[];
    },
    E,
    R
  >,
  settle: (
    position: IExternalOperationPosition,
    parent: C,
  ) => Effect.Effect<C, SE, SR>,
  callerLifetime?: ReadableStream<Uint8Array>,
) {
  const evaluateTree = (
    command: C,
  ): Effect.Effect<
    ICommandOutcome,
    IZerospinError<'command-wait-failed'> | SE,
    R | SR
  > =>
    Effect.gen(function* () {
      // 1 — Resolve siblings concurrently by parent ID and operation index. A
      // conflict interrupts sibling waits while the successful result remains
      // the parent's outcome.
      // Admission is durable. In particular, an execution-time authorization outage
      // must not look like the same outage before the Chain assigned a position.
      const evaluated = yield* evaluate(command).pipe(
        Effect.mapError(error =>
          makeZerospinError({
            code: 'command-wait-failed',
            message:
              'The Chain admitted the command but could not return its outcome.',
            cause: prettyUnknownFailure(error),
          }),
        ),
      );
      const external = evaluated.operations.filter(
        operation => operation.operationName === 'external',
      );
      yield* Effect.forEach(
        external,
        operation =>
          Effect.flatMap(
            settle(
              {
                parentCommandId: evaluated.id,
                operationIndex: operation.operationIndex,
              },
              command,
            ),
            evaluateTree,
          ),
        { concurrency: 'unbounded', discard: true },
      );
      return evaluated.outcome;
    });

  // 2 — Without a disconnect signal the tree runs to completion or failure.
  // Otherwise release the reader whichever side wins.
  if (callerLifetime === undefined) return evaluateTree(command);
  return Effect.acquireUseRelease(
    Effect.sync(() => callerLifetime.getReader()),
    reader => {
      const disconnected = Effect.tryPromise(() => reader.read()).pipe(
        Effect.repeat({ until: read => read.done === true }),
        Effect.ignore,
        Effect.andThen(() =>
          Effect.fail(makeZerospinError('foreground-caller-disconnected')),
        ),
      );
      return Effect.raceFirst(disconnected, evaluateTree(command));
    },
    reader =>
      Effect.tryPromise(() => reader.cancel()).pipe(
        Effect.ignore,
        Effect.ensuring(Effect.sync(() => reader.releaseLock())),
      ),
  );
}

/** Verify the pinned executor's submission if a competing callback already admitted the child. */
export const awaitInvocationDelivery = Effect.fn(
  'Chain.awaitInvocationDelivery',
)(function* <Submission, E, R>(
  readAssignment: () =>
    | { enqueueIndex: number; continuationAdmitted: boolean }
    | undefined,
  inspect: Effect.Effect<IInvocationInspection<Submission>, E, R>,
) {
  while (true) {
    // Read the Chain first so the executor inspection is at least as recent.
    const assignment = readAssignment();
    const { invocation, acknowledgedEnqueueIndex } = yield* inspect;
    if (invocation?.conflict) return yield* Effect.fail(invocation.conflict);
    // A competing callback can be admitted before this assignment reaches the repo.
    if (
      assignment === undefined ||
      (assignment.continuationAdmitted &&
        acknowledgedEnqueueIndex >= assignment.enqueueIndex)
    ) {
      if (invocation === null) return;
      // The Chain can verify its admission while the repo still awaits a reply.
      if (invocation.submission !== null) return invocation.submission;
    }
    yield* Effect.sleep('100 millis');
  }
});

/** A concurrent admission may already have been compacted into published release history. */
export const findPublishedExternalCommand = Effect.fn(
  'findPublishedExternalCommand',
)(function* <
  C extends
    | {
        kind: 'continuation';
        origin: 'external';
        externalOrigin: IExternalOperationPosition;
      }
    | { kind: 'continuation'; origin: 'command' }
    | { kind: 'actor' | 'agent' },
  E,
  R,
>(
  position: IExternalOperationPosition,
  parentIndex: number,
  compactedThroughIndex: number,
  readPage: (page: {
    afterIndex: number;
    maxIndex: number;
  }) => Effect.Effect<{ rows: readonly { row: C; index: number }[] }, E, R>,
) {
  let afterIndex = parentIndex;
  while (afterIndex < compactedThroughIndex) {
    const page = yield* readPage({
      afterIndex,
      maxIndex: compactedThroughIndex,
    });
    const child = page.rows.find(
      ({ row }) =>
        row.kind === 'continuation' &&
        row.origin === 'external' &&
        row.externalOrigin?.parentCommandId === position.parentCommandId &&
        row.externalOrigin.operationIndex === position.operationIndex,
    );
    if (child) return child.row;
    const last = page.rows.at(-1);
    if (!last || last.index <= afterIndex) break;
    afterIndex = last.index;
  }
  return yield* makeZerospinError('external-admitted-command-unavailable');
});
