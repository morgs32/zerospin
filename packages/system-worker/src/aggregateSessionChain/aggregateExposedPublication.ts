import { AggregateExposedCommandSchema } from '@zerospin/core/aggregateSession/AggregateActorCommandSchema/AggregateActorCommandSchema';
import { CommandResolutionSchema } from '@zerospin/core/contracts/CommandResolutionSchema';
import * as Schema from 'effect/Schema';

export const AggregateExposedPublicationSchema = Schema.Struct({
  aggregateIndex: AggregateExposedCommandSchema.fields.aggregateIndex,
  dispositionChainHash:
    AggregateExposedCommandSchema.fields.dispositionChainHash,
  id: AggregateExposedCommandSchema.fields.id,
  commandName: AggregateExposedCommandSchema.fields.commandName,
  delta: AggregateExposedCommandSchema.fields.delta,
  commandResolution: Schema.NullOr(CommandResolutionSchema),
});
export type IAggregateExposedPublication = Schema.Schema.Type<
  typeof AggregateExposedPublicationSchema
>;
