import { CommandResolutionSchema } from '@zerospin/core/contracts/CommandResolutionSchema';
import { ServiceExposedCommandSchema } from '@zerospin/core/serviceSession/ServiceSessionWireSchema';
import * as Schema from 'effect/Schema';

const fields = ServiceExposedCommandSchema.fields;
export const ServiceExposedPublicationSchema = Schema.Struct({
  serviceIndex: fields.serviceIndex,
  dispositionChainHash: fields.dispositionChainHash,
  id: fields.id,
  commandName: fields.commandName,
  delta: fields.delta,
  commandResolution: Schema.NullOr(CommandResolutionSchema),
});
