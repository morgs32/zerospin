import { ensureZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';

import type {
  AggregateAgentProjectionKeySchema,
  ServiceAgentProjectionKeySchema,
} from '../agentSubscriptions/agentSubscriptions.js';
import type { aggregateAgentRepoDbConfig } from '../AggregateAgentRepo/aggregateAgentRepoDbConfig.js';
import type { serviceAgentRepoDbConfig } from '../ServiceAgentRepo/serviceAgentRepoDbConfig.js';

export type IExpectedAgentInstallation = Readonly<
  {
    agentVersion: number;
  } & ({ aggregateVersion: number } | { serviceVersion: number })
> | null;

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
