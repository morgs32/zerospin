import type { ICommandOutcome } from '@zerospin/core/contracts/CommandOutcomeSchema';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';

import type { IEvaluatedAggregateOperation } from '../AggregateVersionChain/evaluatedAggregateCommand.js';
import type { IEvaluatedServiceOperation } from '../ServiceVersionChain/evaluatedServiceCommand.js';

import type { IInvocationInspection } from './invocationStorage.js';

/** A conflict interrupts sibling waits. Each release repo continues its durable work independently. */
export function evaluateForegroundCommand<C, E, R, SE, SR>(
  command: C,
  evaluate: (command: C) => Effect.Effect<
    {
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
    externalCommandId: `cmd_${string}`,
    parent: C,
  ) => Effect.Effect<C, SE, SR>,
): Effect.Effect<ICommandOutcome, E | SE, R | SR> {
  return Effect.gen(function* () {
    const evaluated = yield* evaluate(command);
    const external = evaluated.operations.filter(
      operation => operation.operationName === 'external',
    );
    yield* Effect.forEach(
      external,
      operation =>
        settle(operation.externalCommandId, command).pipe(
          Effect.flatMap(child =>
            evaluateForegroundCommand(child, evaluate, settle),
          ),
        ),
      { concurrency: 'unbounded', discard: true },
    );
    return evaluated.outcome;
  });
}

/** An existing Chain command with this ID can differ from the executor's stored submission. */
export const awaitInvocationDelivery = Effect.fn(
  'Chain.awaitInvocationDelivery',
)(function* <E, R>(
  pendingAssignment: () => boolean,
  inspect: Effect.Effect<IInvocationInspection, E, R>,
) {
  while (true) {
    // Read the handoff first: an empty executor row also occurs before enqueue.
    const pending = pendingAssignment();
    const { invocation } = yield* inspect;
    if (invocation?.conflict) return yield* Effect.fail(invocation.conflict);
    if (!pending && invocation === null) return;
    yield* Effect.sleep('100 millis');
  }
});

/** A concurrent admission may already have been compacted into published release history. */
export const findPublishedExternalCommand = Effect.fn(
  'findPublishedExternalCommand',
)(function* <C extends { id: string }, E, R>(
  id: string,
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
    const child = page.rows.find(({ row }) => row.id === id);
    if (child) return child.row;
    const last = page.rows.at(-1);
    if (!last || last.index <= afterIndex) break;
    afterIndex = last.index;
  }
  return yield* makeZerospinError('external-admitted-command-unavailable');
});
