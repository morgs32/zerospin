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
const catalogActivity = sdk.makeModel({
  definition: sdk.defineModel({
    name: 'catalogActivity',
    abbreviation: 'catv',
  }),
  version: 1,
  indexes: [],
  attributes: { position: sdk.primitives.integer() },
});
const models = { catalogMembership: catalogMembershipV1, catalogActivity };
const db = sdk.makeQueryDbVersion({ models });

export const catalogMemberV1 = makeActor({
  definition: defineServiceActor({ name: 'catalogMember' }),
  version: 1,
  db,
  membership: 'catalogMembership',
  authentication: {
    identity,
    credentialsSchema: Schema.Struct({
      region: Schema.Literals(['east', 'west', 'visitor']),
    }),
    authenticate: ({ credentials }) =>
      Effect.succeed({
        identity: { userId: 'same-account', region: credentials.region },
        claims: {},
      }),
  },
  accessSchema: Schema.Struct({ region: Schema.String }),
  authorize: ({ db, identity }) =>
    Effect.gen(function* () {
      if (identity.region === 'visitor') return { region: identity.region };
      const membership = yield* db.findFirst(catalogMembershipV1, {
        where: {
          userId: { eq: identity.userId },
          region: { eq: identity.region },
        },
      });
      if (!membership) {
        return yield* new ActorAccessDenied();
      }
      return { region: membership.region };
    }),
  ownedModels: { catalogActivity },
  operations: { record: catalogActivity.operations.create },
  onEvaluatedCommand: ({ command, identity, access, db, operations }) =>
    Effect.gen(function* () {
      if (identity.region !== access.region) return;
      const position = command.serviceIndex;
      const previous = yield* db
        .findFirst(catalogActivity, {
          where: { position: { eq: position } },
        })
        .pipe(Effect.catchCause(() => Effect.succeed(undefined)));
      if (!previous) {
        yield* operations.record({
          resourceId: sdk.prefixId(catalogActivity, String(position)),
          attributes: { position },
        });
      }
    }),
  exposedModels: models,
  session: {},
  selections: {
    catalogMembership: db.findMany(catalogMembershipV1),
    catalogActivity: db.findMany(catalogActivity),
  },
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
