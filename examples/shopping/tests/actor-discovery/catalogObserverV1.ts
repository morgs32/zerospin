import * as sdk from '@zerospin/sdk';
import { defineServiceActor, makeActor } from '@zerospin/sdk/server';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { productV1 } from '../../src/zerospin/services/marketplace/models/product/ProductV1.ts';

const db = sdk.makeQueryDbVersion({
  models: { [productV1.modelName]: productV1 },
});
const identity = sdk.makeIdentity({ id: productV1.propertiesShape.id });
export const catalogObserverV1 = makeActor({
  definition: defineServiceActor({ name: 'catalogObserver' }),
  version: 1,
  db,
  identities: db.findMany(productV1),
  selections: {},
  authentication: {
    identity,
    credentialsSchema: Schema.Never,
    authenticate: () => Effect.never,
  },
});
