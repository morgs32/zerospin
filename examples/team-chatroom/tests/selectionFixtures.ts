import { SystemSpecSchema } from '@zerospin/core/system/SystemSpecSchema';
import * as sdk from '@zerospin/sdk';
import * as server from '@zerospin/sdk/server';
import { sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

const definition = sdk.defineModel({
  name: 'profile',
  abbreviation: 'pro',
});
export const profile = sdk.makeModel({
  definition,
  version: 1,
  indexes: [],
  attributes: {
    organizationId: sdk.primitives.text(),
    username: sdk.primitives.text(),
  },
});
const exposed = sdk.makeLimitedModel({
  definition,
  version: 1,
  indexes: [],
  attributes: { username: profile.attributes.username },
});
const models = { profile };
const db = sdk.makeQueryDbVersion({ models });
const memberProfiles = server.makeActor({
  definition: server.defineServiceActor({ name: 'memberProfiles' }),
  version: 1,
  db,
  publication: { exposedModels: { profile: exposed } },
  selections: {
    profile: db.findMany(profile, {
      where: { organizationId: { eq: sql.placeholder('aggregateId') } },
    }),
  },
});
const users = sdk.defineService({ name: 'users' });
const saveProfile = sdk.makeContract({
  definition: sdk.defineServiceContract('saveProfile'),
  version: 1,
  payload: {
    organizationId: sdk.primitives.text(),
    username: sdk.primitives.text(),
  },
  models: {
    profile: { model: profile, fields: ['organizationId', 'username'] },
  },
  operations: {
    create: profile.operations.create,
    update: profile.operations.update,
  },
  program: Effect.fn('saveProfile')(function* (props) {
    const { db, operations, payload } = props;
    const resourceId = sdk.prefixId(profile, payload.organizationId);
    const existing = yield* db.findFirst(profile, {
      where: { id: { eq: resourceId } },
    });
    if (!existing) {
      yield* operations.create({ resourceId, attributes: payload });
    } else if (existing.username !== payload.username) {
      yield* operations.update({ resourceId, attributes: payload });
    }
  }),
});
export const profileService = server.makeService({
  definition: users,
  version: 1,
  models,
  actors: {
    memberProfiles,
    system: server.makeActor({
      definition: server.defineServiceActor({ name: 'system' }),
      version: 1,
      db,
      selections: { profile: db.findMany(profile) },
      contracts: { saveProfile },
    }),
  },
});
export const organization = server.makeAggregate({
  definition: sdk.defineAggregate({ name: 'organization' }),
  version: 1,
  actors: {
    system: server.makeActor({
      definition: server.defineAggregateActor({ name: 'system' }),
      version: 1,
      db: sdk.makeQueryDbVersion({ models: {} }),
      selections: {},
    }),
  },
  imports: {
    profile: sdk.importServiceSelection({
      service: users,
      serviceVersion: 1,
      actorName: 'memberProfiles',
      actorVersion: 1,
      namespace: 'members',
      model: exposed,
    }),
  },
});
export const profileSystem = server.makeSystem({
  name: 'chatroom',
  aggregates: { organization: { releases: { 1: organization } } },
  services: { users: { releases: { 1: profileService } } },
});
export const profileSpec = Schema.decodeUnknownSync(SystemSpecSchema)(
  server.makeSystemSpec({ system: profileSystem }),
  { onExcessProperty: 'error' },
);
