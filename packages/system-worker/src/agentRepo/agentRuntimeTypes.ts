import { VersionSchema } from '@zerospin/core/declaration/VersionSchema';
import { ensureZerospinError, mapParseError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import type {
  AggregateAgentProjectionKeySchema,
  ServiceAgentProjectionKeySchema,
} from '../agentSubscriptions/agentSubscriptions.js';
import type { aggregateAgentRepoDbConfig } from '../AggregateAgentRepo/aggregateAgentRepoDbConfig.js';
import type { serviceAgentRepoDbConfig } from '../ServiceAgentRepo/serviceAgentRepoDbConfig.js';

export const ExpectedAgentInstallation = Schema.NullOr(
  Schema.Union([
    Schema.Struct({
      agentVersion: VersionSchema,
      aggregateVersion: VersionSchema,
    }),
    Schema.Struct({
      agentVersion: VersionSchema,
      serviceVersion: VersionSchema,
    }),
  ]),
);
export type IExpectedAgentInstallation = typeof ExpectedAgentInstallation.Type;

const AgentInitializationRequest = Schema.Struct({
  expectedBinding: Schema.optionalKey(ExpectedAgentInstallation),
  importAttempt: Schema.optionalKey(VersionSchema),
  removedAgentVersion: Schema.optionalKey(VersionSchema),
}).check(
  Schema.makeFilter(
    ({ expectedBinding, importAttempt, removedAgentVersion }) => {
      if (removedAgentVersion !== undefined) {
        return expectedBinding === null && importAttempt === undefined;
      }
      return (
        importAttempt === undefined ||
        (expectedBinding !== undefined && expectedBinding !== null)
      );
    },
  ),
);
export type IAgentInitializationRequest =
  typeof AgentInitializationRequest.Type;

export const decodeAgentInitializationRequest = (input: unknown) =>
  Schema.decodeUnknownEffect(AgentInitializationRequest)(input, {
    onExcessProperty: 'error',
  }).pipe(
    mapParseError({
      code: 'agent-initialization-request-invalid',
      prefix: 'Invalid Agent initialization request',
    }),
  );

export type IAgentProjectionKey =
  | typeof AggregateAgentProjectionKeySchema.Type
  | typeof ServiceAgentProjectionKeySchema.Type;
export type IAgentDelivery =
  | typeof aggregateAgentRepoDbConfig.tables.commandDeliveryOutbox.codec.Type
  | typeof serviceAgentRepoDbConfig.tables.commandDeliveryOutbox.codec.Type;
export const agentOperation = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.mapError(error =>
      ensureZerospinError({ code: 'agent-node-operation-failed', error }),
    ),
  );
