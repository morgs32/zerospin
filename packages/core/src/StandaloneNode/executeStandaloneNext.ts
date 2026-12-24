import { isZerospinError, makeZerospinError } from '@zerospin/error';
import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';

import type { IAggregateNodeCommand } from '../AggregateNode/types.ts';
import type { IAggregateExposedCommand } from '../aggregateSession/types.ts';

import type { StandaloneAggregateNode } from './StandaloneAggregateNode.ts';

const isExecutionStorageCode = Schema.is(
  Schema.Literals([
    'node-metadata-missing',
    'node-command-input-missing',
    'node-execution-checkpoint-invalid',
    'node-command-final-missing',
    'node-outcome-conflict',
    'node-index-invalid',
    'standalone-capability-stale',
    'node-closed',
    'node-persistence-failed',
  ]),
);

function executionStorageFailure(cause: unknown) {
  if (
    isZerospinError(cause) &&
    !('scope' in cause) &&
    isExecutionStorageCode(cause.code)
  ) {
    return makeZerospinError({
      code: cause.code,
      message: cause.message,
      status: cause.status,
      cause: cause.cause,
      extra: cause.extra,
    });
  }
  throw cause;
}

/** Keep the authored exit intact while the existing Node transaction rolls back and releases its gate. */
export const executeStandaloneNext = <E, R>(props: {
  node: StandaloneAggregateNode;
  manual?: boolean;
  expectedNodeId?: string;
  execute(
    command: Extract<IAggregateNodeCommand, { nodeId: string }> & {
      id: `cmd_${string}`;
    },
    checkpoint: Awaited<
      ReturnType<StandaloneAggregateNode['snapshot']>
    >['metadata'],
  ): Effect.Effect<IAggregateExposedCommand, E, R>;
}) => {
  const execute = props.execute.bind(props);
  const { node, manual, expectedNodeId } = props;
  return Effect.gen(function* () {
    const context = yield* Effect.context<R>();
    let executionFailure: Cause.Cause<E> | undefined;
    const result = yield* Effect.tryPromise({
      try: signal =>
        node.executeNext(
          async (command, checkpoint) => {
            const execution = await Effect.runPromiseExit(
              execute(command, checkpoint).pipe(Effect.provide(context)),
              { signal },
            );
            if (Exit.isFailure(execution)) {
              executionFailure = execution.cause;
              const reason = execution.cause.reasons[0];
              if (
                manual &&
                execution.cause.reasons.length === 1 &&
                reason &&
                Cause.isFailReason(reason) &&
                isZerospinError(reason.error) &&
                !('scope' in reason.error) &&
                reason.error.code === 'node-persistence-failed'
              ) {
                throw reason.error;
              }
              throw execution.cause;
            }
            return execution.value;
          },
          {
            ...(manual === undefined ? {} : { manual }),
            ...(expectedNodeId === undefined ? {} : { expectedNodeId }),
          },
        ),
      catch: cause => cause,
    }).pipe(Effect.result);
    if (Result.isSuccess(result)) return result.success;
    // A failed outer rollback takes precedence over the authored exit.
    if (executionFailure !== undefined && result.failure === executionFailure) {
      return yield* Effect.failCause(executionFailure);
    }
    return yield* executionStorageFailure(result.failure);
  });
};
