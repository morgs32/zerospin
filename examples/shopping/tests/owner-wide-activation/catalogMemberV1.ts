import { ActorAccessDenied } from '@zerospin/core/actor/ActorAccessDenied';
import * as sdk from '@zerospin/sdk';
import { defineServiceActor, makeActor } from '@zerospin/sdk/server';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

const identity = sdk.makeIdentity({
  userId: sdk.primitives.text(),
  region: sdk.primitives.text(),
});
const catalogMembership = sdk.defineModel({
  name: 'catalogMembership',
  abbreviation: 'cme',
});
export const catalogMembershipV1 = sdk.makeModel({
  definition: catalogMembership,
  version: 1,
  indexes: [],
  attributes: {
    userId: sdk.primitives.text(),
    region: sdk.primitives.text(),
  },
});
const models = { catalogMembership: catalogMembershipV1 };
const db = sdk.makeQueryDbVersion({ models });

export const catalogMemberV1 = makeActor({
  definition: defineServiceActor({ name: 'catalogMember' }),
  version: 1,
  db,
  membership: 'catalogMembership',
  authentication: {
    identity,
    credentialsSchema: Schema.Struct({
      region: Schema.Literals(['east', 'west']),
    }),
    authenticate: ({ credentials }) =>
      Effect.succeed({
        identity: { userId: 'same-account', region: credentials.region },
        claims: {},
      }),
  },
  authorize: ({ db, identity }) =>
    Effect.gen(function* () {
      const membership = yield* db.findFirst(catalogMembershipV1, {
        where: {
          userId: { eq: identity.userId },
          region: { eq: identity.region },
        },
      });
      if (!membership) {
        return yield* new ActorAccessDenied();
      }
    }),
  exposedModels: models,
  session: {},
  selections: { catalogMembership: db.findMany(catalogMembershipV1) },
});

export const setCatalogMembershipV1 = sdk.makeContract({
  definition: sdk.defineServiceContract('setCatalogMembership'),
  version: 1,
  payload: {
    resourceId: sdk.modelId({ model: catalogMembership }),
    userId: sdk.primitives.text(),
    region: sdk.primitives.text(),
    active: sdk.primitives.boolean(),
  },
  models: { catalogMembership: { model: catalogMembershipV1, fields: [] } },
  operations: {
    grant: catalogMembershipV1.operations.create,
    withdraw: catalogMembershipV1.operations.delete,
  },
  program: ({
    db,
    operations,
    payload: { resourceId, userId, region, active },
  }) =>
    Effect.gen(function* () {
      const row = yield* db.findFirst(catalogMembershipV1, {
        where: { id: { eq: resourceId } },
      });
      if (active && !row) {
        yield* operations.grant({ resourceId, attributes: { userId, region } });
      }
      if (!active && row) yield* operations.withdraw({ resourceId });
    }),
});
