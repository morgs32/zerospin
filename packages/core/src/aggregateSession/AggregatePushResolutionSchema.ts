import * as Schema from 'effect/Schema';
import * as Struct from 'effect/Struct';

import { CommandOutcomeSchema } from '../contracts/CommandOutcomeSchema.ts';
import { EncodedActorAggregateCommandSchema } from '../contracts/CommandSchema.ts';

/** The Node can match its encoded original even when it lost the admission reply. */
export const AggregatePushResolutionSchema = Schema.Struct({
  ...Struct.omit(EncodedActorAggregateCommandSchema.fields, ['claims']),
  identity: Schema.JsonObject,
  aggregateIndex: Schema.Int.check(Schema.isGreaterThan(0)),
  dispositionChainHash: Schema.String.check(
    Schema.isPattern(/^[a-f0-9]{64}$/u),
  ),
  outcome: CommandOutcomeSchema,
});

export type IAggregatePushResolution =
  typeof AggregatePushResolutionSchema.Type;
