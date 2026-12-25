import {
  CommandOutcomeSchema,
  type ICommandOutcome,
} from '@zerospin/core/contracts/CommandOutcomeSchema';
import type { IApiFailure } from '@zerospin/core/utils/getApi/getApi';
import { makeZerospinError, type IAnyError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import type * as Scope from 'effect/Scope';

const isOutcome = Schema.is(Schema.toType(CommandOutcomeSchema));
const uncertain = () =>
  makeZerospinError({
    code: 'command-admission-uncertain',
    message:
      'No reliable command reply. The Chain may have admitted this invocation.',
  });

/** Once the batch has been sent, a broken connection cannot prove refusal. Never resubmit here. */
export function commandReply(
  reply: Effect.Effect<ICommandOutcome, IApiFailure | IAnyError, Scope.Scope>,
) {
  return reply.pipe(
    Effect.scoped,
    Effect.catchDefect(() => Effect.fail(uncertain())),
    Effect.mapError(error =>
      error.code === 'rpc-invocation-failed' ||
      error.code === 'rpc-invalid-response' ||
      error.code === 'rpc-envelope-invalid'
        ? uncertain()
        : error,
    ),
    Effect.flatMap(outcome =>
      isOutcome(outcome) ? Effect.succeed(outcome) : Effect.fail(uncertain()),
    ),
  );
}

// Disposing a Cap'n Web batch alone cannot cancel an HTTP request already in flight.
// Give each invocation its own signal so interruption releases only its Chain waiter.
export const commandRequest = Effect.fn('commandRequest')(function* (
  url: string,
) {
  const controller = yield* Effect.acquireRelease(
    Effect.sync(() => new AbortController()),
    controller => Effect.sync(() => controller.abort()),
  );
  return yield* Effect.try({
    try: () => new Request(url, { signal: controller.signal }),
    catch: () => makeZerospinError('rpc-selection-failed'),
  });
});
