import { describe, expect, it } from '@effect/vitest';
import { makeResourceDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { readActorSelection } from '@zerospin/core/models/reads/readActorSelection';
import { getServiceSelectionSubscriptions } from '@zerospin/core/system/selectionSubscriptions';
import { openHarnessDb } from '@zerospin/core/testing/systemHarness/openHarnessDb';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';

import { profileService as release } from './selection/profileServiceV1.ts';
import { profileServiceV2 } from './selection/profileServiceV2.ts';
import { profile } from './selection/profileV1.ts';
import { profileSpec as spec } from './selectionFixtures.ts';

describe('Organization profile subscriptions', () => {
  it.effect(
    'binds the Users profile selection to each verified Organization ID',
    () =>
      Effect.gen(function* () {
        const store = yield* openHarnessDb(
          makeResourceDbConfig({ models: { profile } }),
        );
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
      const store = yield* openHarnessDb(
        makeResourceDbConfig({ models: { profile } }),
      );
      const refused = yield* Effect.exit(
        readActorSelection({
          db: store,
          spec,
          key,
          binding: { ...binding, ...row.patch },
          release:
            'wrongRelease' in row && row.wrongRelease
              ? profileServiceV2
              : release,
        }),
      );
      expect(Exit.findErrorOption(refused)).toMatchObject({
        value: { code: 'selection-binding-mismatch' },
      });
    }),
  );
});
