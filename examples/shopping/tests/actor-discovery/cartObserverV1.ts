import * as sdk from '@zerospin/sdk';
import { defineAggregateActor, makeActor } from '@zerospin/sdk/server';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { cartV1 } from '../../src/zerospin/aggregates/user/models/cart/CartV1.ts';

const db = sdk.makeQueryDbVersion({ models: { [cartV1.modelName]: cartV1 } });
const identity = sdk.makeIdentity({ id: cartV1.propertiesShape.id });
export const cartObserverV1 = makeActor({
  definition: defineAggregateActor({ name: 'cartObserver' }),
  version: 1,
  db,
  identities: db.findMany(cartV1),
  selections: {},
  authentication: {
    identity,
    credentialsSchema: Schema.Never,
    authenticate: () => Effect.never,
  },
});
