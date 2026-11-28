import { defineAggregate } from '@zerospin/core/aggregate/defineAggregate';
import { makeAggregateRelease } from '@zerospin/core/aggregate/make/makeAggregateRelease';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import { makeAggregateActorRelease } from '@zerospin/core/aggregateActor/make/makeAggregateActorRelease/makeAggregateActorRelease';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { Effect } from 'effect';

import { clerkCredentialsSchema } from '../../../examples/shopping/src/zerospin/claims';
import { verifyClerkIdentity } from '../../../examples/shopping/src/zerospin/verifyClerkIdentity';

/**
 * Named actor versions own aggregate identity, definition authorization,
 * model filters, and capability adapters.
 * Aggregate versions own models, contracts, and shared/internal adapters.
 * Services retain their existing identity declarations.
 *
 * Contracts consume domain capability interfaces. Actor adapters interpret
 * private identities, including different providers, accounts, and claim shapes.
 * The actor that owns the contract is the authorization. A capability that only
 * checks that its installing actor is present is not a seam.
 * Refusing adapters return declared failures; missing wiring is a configuration defect.
 * Guards may suspend without an execution DB. Programs and their capabilities
 * are synchronous. Guards receive the invocation database as `db`.
 * Claims include partition-identifying fields and additional authenticated fields.
 * Actor authentication supplies verified userId and the owning Aggregate ID. Contracts declare reusable claims schemas.
 * Guards and programs receive decoded claims as an argument. Service actor commands
 * retain exact actor Origin and full claims; service System commands have explicit
 * System Origin and pass null claims. Service declarations have no agent registry.
 *
 * Sessions bind actorName/version and declare their claims schema.
 * Browser/session layers supply browser adapters without importing server actors.
 * A model schema may support program mutations without exposing any server rows;
 * only entries in actor.capturedSelections participate in projection.
 *
 * Commands retain exact actor name/version and encoded claims. Resolve that
 * definition across supported aggregate versions, including on replay; never use latest.
 * System commands retain explicit System Origin and use explicit internal adapters.
 * Actor projection identity includes actor name/version and the verified userId.
 * @bad Merge all identities into one role union or inject unrelated identity tags with null.
 * @bad Capture an invocation's database or claims in a shared long-lived adapter.
 * @bad Treat an omitted model filter as unrestricted visibility.
 * @bad Import authenticate callbacks into browser bundles.
 */
const db = makeQueryDbVersion({ models: {} });
export const shopperActorV1 = makeAggregateActorRelease(
  defineAggregateActor({ name: 'shopper' }),
  {
    version: 1,
    db,
    exposedModels: db.models,
    authentication: {
      credentialsSchema: clerkCredentialsSchema,
      authenticate: ({ credentials }) =>
        verifyClerkIdentity(credentials).pipe(
          Effect.map(userId => ({ userId, aggregateId: userId })),
        ),
    },
    contracts: {},
    selections: {},
  },
);
export const shopper = makeAggregateRelease(
  defineAggregate({ name: 'shopper' }),
  {
    version: 1,
    models: {},
    actors: { shopper: shopperActorV1 },
  },
);
