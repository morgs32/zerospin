import { CommandOutcomeSchema } from '@zerospin/core/contracts/CommandOutcomeSchema';
import type { DirectSystemServiceCommandSchema } from '@zerospin/core/contracts/CommandSchema';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { ServiceChains } from '../repoServices/ServiceChains.js';
import { makeCallerLifetime } from '../SystemApi/makeCallerLifetime.js';

/** Execute the original and its external descendants on the addressed Chain. */
export const executeDirectServiceCommand = Effect.fn(
  'executeDirectServiceCommand',
)(function* (props: {
  systemId: string;
  callerSignal?: AbortSignal | undefined;
  command: typeof DirectSystemServiceCommandSchema.Type;
}) {
  const { command, systemId, callerSignal } = props;
  const chain = yield* (yield* ServiceChains).getRepo({
    key: { systemId, serviceName: command.serviceName },
  });
  using lifetime = callerSignal && makeCallerLifetime(callerSignal);
  const outcome = yield* Effect.promise(() =>
    chain.executeDirectSystemCommand({
      command,
      ...(lifetime && { callerLifetime: lifetime.stream }),
    }),
  ).pipe(Effect.flatMap(readRpcEnvelope));
  return yield* Schema.decodeUnknownEffect(Schema.toType(CommandOutcomeSchema))(
    outcome,
  );
});
