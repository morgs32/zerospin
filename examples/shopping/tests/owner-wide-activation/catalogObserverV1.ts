import * as sdk from '@zerospin/sdk';
import { defineServiceActor, makeActor } from '@zerospin/sdk/server';

export const catalogObserverV1 = makeActor({
  definition: defineServiceActor({ name: 'catalogObserver' }),
  version: 1,
  db: sdk.makeQueryDbVersion({ models: {} }),
  selections: {},
  ownerWide: {
    identityShape: sdk.makeIdentity({ role: sdk.primitives.text() }),
    identity: { role: 'observer' },
  },
});
