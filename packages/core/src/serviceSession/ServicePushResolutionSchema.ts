import * as Schema from 'effect/Schema';
import * as Struct from 'effect/Struct';

import { CommandOutcomeSchema } from '../contracts/CommandOutcomeSchema.ts';
import { EncodedActorServiceCommandSchema } from '../contracts/CommandSchema.ts';

/** Match a retained evaluation to the submitting Node's encoded original. */
export const ServicePushResolutionSchema = Schema.Struct({
  ...Struct.omit(EncodedActorServiceCommandSchema.fields, ['claims']),
  identity: Schema.JsonObject,
  serviceIndex: Schema.Int.check(Schema.isGreaterThan(0)),
  dispositionChainHash: Schema.String.check(
    Schema.isPattern(/^[a-f0-9]{64}$/u),
  ),
  outcome: CommandOutcomeSchema,
});

export type IServicePushResolution = typeof ServicePushResolutionSchema.Type;

export const ServicePushResolutionPageSchema = Schema.Struct({
  resolutions: Schema.Array(ServicePushResolutionSchema).check(
    Schema.isMaxLength(64),
  ),
  through: Schema.Int.check(
    Schema.isBetween({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
  ),
  hasMore: Schema.Boolean,
});
