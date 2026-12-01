import type { ICommandOutcome } from '@zerospin/core/contracts/CommandOutcomeSchema';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';

import type { IEvaluatedAggregateOperation } from '../AggregateVersionChain/evaluatedAggregateCommand.js';
import type { IEvaluatedServiceOperation } from '../ServiceVersionChain/evaluatedServiceCommand.js';

/** Every child already has a stable Chain position. Evaluate its descendants before returning. */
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
  settle: (externalCommandId: string, parent: C) => Effect.Effect<C, SE, SR>,
): Effect.Effect<ICommandOutcome, E | SE, R | SR> {
  return Effect.gen(function* () {
    const evaluated = yield* evaluate(command);
    const external = evaluated.operations.filter(
      operation => operation.operationName === 'external',
    );
    const exits = yield* Effect.forEach(
      external,
      operation =>
        settle(operation.externalCommandId, command).pipe(
          Effect.flatMap(child =>
            evaluateForegroundCommand(child, evaluate, settle),
          ),
          Effect.asVoid,
          Effect.exit,
        ),
      { concurrency: 'unbounded' },
    );
    for (const exit of exits) {
      if (Exit.isFailure(exit)) return yield* Effect.failCause(exit.cause);
    }
    return evaluated.outcome;
  });
}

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
