import { describe, expect, it } from '@effect/vitest';
import { makeResourceDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { readActorSelection } from '@zerospin/core/models/reads/readActorSelection';
import { getServiceSelectionSubscriptions } from '@zerospin/core/system/selectionSubscriptions';
import { SystemSpecSchema } from '@zerospin/core/system/SystemSpecSchema';
import { openHarnessDb } from '@zerospin/core/testing/systemHarness/openHarnessDb';
import * as sdk from '@zerospin/sdk';
import * as server from '@zerospin/sdk/server';
import { sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

describe('Organization profile subscriptions', () => {
  const definition = sdk.defineModel({
    name: 'profile',
    abbreviation: 'pro',
  });
  const profile = sdk.makeModel({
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
  const release = server.makeService({
    definition: users,
    version: 1,
    models,
    actors: { memberProfiles },
  });
  const organization = server.makeAggregate({
    definition: sdk.defineAggregate({ name: 'organization' }),
    version: 1,
    actors: {},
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
  const system = server.makeSystem({
    name: 'chatroom',
    aggregates: { organization: { releases: { 1: organization } } },
    services: { users: { releases: { 1: release } } },
  });
  const spec = Schema.decodeUnknownSync(SystemSpecSchema)(
    server.makeSystemSpec({ system }),
    { onExcessProperty: 'error' },
  );
  it.effect(
    'binds the Users profile selection to each verified Organization ID',
    () =>
      Effect.gen(function* () {
        const store = yield* openHarnessDb(makeResourceDbConfig({ models }));
        const members = [
          ['acme', 'alice'],
          ['beacon', 'bob'],
        ] as const;
        for (const [organizationId, username] of members) {
          store
            .insert(profile.drizzleSchema)
            .values(
              yield* profile.table.encodeRow({
                id: `pro_${username}`,
                organizationId,
                username,
                createdAt: new Date(0),
                updatedAt: new Date(0),
              }),
            )
            .run();
        }
        for (const [aggregateId, username] of members) {
          const key = {
            systemId: 'chatroom',
            aggregateName: 'organization',
            aggregateVersion: 1,
            aggregateId,
            serviceName: 'users',
            serviceVersion: 1,
          };
          const [declared] = getServiceSelectionSubscriptions(spec, key);
          const read = { db: store, release, spec, key };
          const rows = yield* readActorSelection({
            ...read,
            binding: declared,
          });
          expect(rows).toMatchObject([{ id: `pro_${username}`, username }]);
          expect(rows[0]).not.toHaveProperty('organizationId');
        }
      }),
  );

  it.effect.each([
    { field: 'System', patch: { systemId: 'other' } },
    { field: 'Aggregate', patch: { aggregateName: 'team' } },
    { field: 'Aggregate release', patch: { aggregateVersion: 2 } },
    { field: 'Organization ID', patch: { aggregateId: 'beacon' } },
    { field: 'Service', patch: { serviceName: 'search' } },
    { field: 'Service release', patch: { serviceVersion: 2 } },
    { field: 'Actor', patch: { actorName: 'other' } },
    { field: 'Actor release', patch: { actorVersion: 2 } },
    { field: 'namespace', patch: { namespace: 'private' } },
    { field: 'executing release', patch: {}, wrongRelease: true },
  ])('refuses a mismatched $field before returning profiles', row =>
    Effect.gen(function* () {
      const key = {
        systemId: 'chatroom',
        aggregateName: 'organization',
        aggregateVersion: 1,
        aggregateId: 'acme',
        serviceName: 'users',
        serviceVersion: 1,
      };
      const [binding] = getServiceSelectionSubscriptions(spec, key);
      const store = yield* openHarnessDb(makeResourceDbConfig({ models }));
      const error = yield* Effect.flip(
        readActorSelection({
          db: store,
          spec,
          key,
          binding: { ...binding, ...row.patch },
          release:
            'wrongRelease' in row && row.wrongRelease
              ? server.upgradeService({ branchFrom: release, version: 2 })
              : release,
        }),
      );
      expect(error.code).toBe('selection-binding-mismatch');
    }),
  );
});
