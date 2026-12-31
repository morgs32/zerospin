import { makeActor } from '@zerospin/core/actor/makeActor';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { primitives } from '@zerospin/shapes';

export const accountObserverV1 = makeActor({
  definition: defineAggregateActor({ name: 'accountObserver' }),
  version: 1,
  db: makeQueryDbVersion({ models: {} }),
  selections: {},
  ownerWide: {
    identityShape: makeIdentity({
      role: primitives.text(),
      since: primitives.date(),
    }),
    identity: { role: 'observer', since: '2026-12-30T00:00:00.000Z' },
  },
});
