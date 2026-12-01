import { CommandOutcomeSchema } from '@zerospin/core/contracts/CommandOutcomeSchema';
import type { DirectSystemAggregateCommandSchema } from '@zerospin/core/contracts/CommandSchema';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { AggregateChains } from '../repoServices/AggregateChains.js';

/** Execute the original and its external descendants on the addressed Chain. */
export const executeSystemAggregateCommand = Effect.fn(
  'executeSystemAggregateCommand',
)(function* (props: {
  systemId: string;
  command: typeof DirectSystemAggregateCommandSchema.Type;
}) {
  const { command, systemId } = props;
  const chain = yield* (yield* AggregateChains).getRepo({
    key: {
      systemId,
      aggregateName: command.aggregateName,
      aggregateId: command.aggregateId,
    },
  });
  const outcome = yield* Effect.promise(() =>
    chain.executeDirectSystemCommand({ command }),
  ).pipe(Effect.flatMap(readRpcEnvelope));
  return yield* Schema.decodeUnknownEffect(Schema.toType(CommandOutcomeSchema))(
    outcome,
  );
});
