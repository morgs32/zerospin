import { makeActor } from '@zerospin/core/actor/makeActor';
import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { defineServiceActor } from '@zerospin/core/serviceActor/defineServiceActor';
import { primitives } from '@zerospin/shapes';

export const reservationObserverV1 = makeActor({
  definition: defineServiceActor({ name: 'reservationObserver' }),
  version: 1,
  db: makeQueryDbVersion({ models: {} }),
  selections: {},
  ownerWide: {
    identityShape: makeIdentity({ role: primitives.text() }),
    identity: { role: 'observer' },
  },
});
