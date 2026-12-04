import { CommandOutcomeSchema } from '@zerospin/core/contracts/CommandOutcomeSchema';
import type { DirectSystemAggregateCommandSchema } from '@zerospin/core/contracts/CommandSchema';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { AggregateChains } from '../repoServices/AggregateChains.js';
import { makeCallerLifetime } from '../SystemApi/makeCallerLifetime.js';

/** Execute the original and its external descendants on the addressed Chain. */
export const executeSystemAggregateCommand = Effect.fn(
  'executeSystemAggregateCommand',
)(function* (props: {
  systemId: string;
  callerSignal?: AbortSignal | undefined;
  command: typeof DirectSystemAggregateCommandSchema.Type;
}) {
  const { command, systemId, callerSignal } = props;
  const chain = yield* (yield* AggregateChains).getRepo({
    key: {
      systemId,
      aggregateName: command.aggregateName,
      aggregateId: command.aggregateId,
    },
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
