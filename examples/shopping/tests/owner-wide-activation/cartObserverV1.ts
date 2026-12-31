import * as sdk from '@zerospin/sdk';
import { defineAggregateActor, makeActor } from '@zerospin/sdk/server';

export const cartObserverV1 = makeActor({
  definition: defineAggregateActor({ name: 'cartObserver' }),
  version: 1,
  db: sdk.makeQueryDbVersion({ models: {} }),
  selections: {},
  ownerWide: {
    identityShape: sdk.makeIdentity({
      role: sdk.primitives.text(),
      since: sdk.primitives.date(),
    }),
    identity: { role: 'observer', since: '2026-12-30T00:00:00.000Z' },
  },
});
