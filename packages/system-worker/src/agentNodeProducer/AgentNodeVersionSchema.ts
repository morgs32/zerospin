import { VersionSchema } from '@zerospin/core/declaration/VersionSchema';
import * as Schema from 'effect/Schema';

export const AgentNodeVersionSchema = Schema.Struct({
  agentName: Schema.NonEmptyString,
  agentVersion: VersionSchema,
});

export type IAgentNodeVersion = typeof AgentNodeVersionSchema.Type;
