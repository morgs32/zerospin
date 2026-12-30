import { describe, expect, it } from '@effect/vitest';
import { makeResourceDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import type { IAnyModels } from '@zerospin/core/models/types';
import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { getServiceSelectionSubscriptions } from '@zerospin/core/system/selectionSubscriptions';
import { openHarnessDb } from '@zerospin/core/testing/systemHarness/openHarnessDb';
import * as Effect from 'effect/Effect';
import { identity } from 'effect/Function';
import * as Layer from 'effect/Layer';
import { afterAll } from 'vitest';

/* oxlint-disable eslint/no-restricted-imports -- Exercise both VersionRepo materialization transactions. */
import { materializeCommandTx as materializeService } from '../../../packages/owner-release-worker/src/ServiceVersionRepo/materializeCommandTx.ts';
import {
  aggregateSelectionDbConfig,
  enrollAggregateSelectionTx,
  enrollServiceSelectionTx,
  selectionDbConfig,
} from '../../../packages/system-worker/src/makeSelectionFanoutQueue/selectionStorage.ts';
import { serviceVersionRepoDbConfig } from '../../../packages/system-worker/src/ServiceVersionRepo/serviceVersionRepoDbConfig.ts';

import { directoryTeamV2 } from './selection/directoryTeamV2.ts';
import { profileService } from './selection/profileServiceV1.ts';
import { profileSpec, profileSystem } from './selectionFixtures.ts';
/* oxlint-enable eslint/no-restricted-imports */

const { managedRuntime } = makeConfig({ system: profileSystem });
afterAll(() => managedRuntime.dispose());
const { selections, subscriptions, pendingChanges } = selectionDbConfig.schema;
const users = {
  systemId: 'chatroom',
  aggregateName: 'team',
  aggregateId: 'red',
  aggregateVersion: 2,
  serviceName: 'users',
  serviceVersion: 1,
  actorName: 'directoryPublisher',
  actorVersion: 1,
  namespace: 'directoryPublisher',
};

describe('Actor selection source', () => {
  it.effect(
    'preserves enrollment and acknowledgement while adding a late subscriber at the current tip',
    () =>
      Effect.gen(function* () {
        const models: IAnyModels = directoryTeamV2.models;
        const db = yield* openHarnessDb(
          makeResourceDbConfig({
            models,
            otherTables: aggregateSelectionDbConfig.tables,
          }),
        );
        yield* enrollAggregateSelectionTx(db, users, directoryTeamV2);
        yield* enrollAggregateSelectionTx(db, users, directoryTeamV2);
        expect(db.select().from(subscriptions).all()).toMatchObject([
          { enrolledAt: 0, acknowledgedIndex: null },
        ]);

        db.update(selections).set({ tip: 42 }).run();
        db.update(subscriptions).set({ acknowledgedIndex: 41 }).run();
        yield* enrollAggregateSelectionTx(db, users, directoryTeamV2);
        yield* enrollAggregateSelectionTx(
          db,
          { ...users, serviceName: 'search' },
          directoryTeamV2,
        );
        expect(
          db
            .select()
            .from(subscriptions)
            .orderBy(subscriptions.enrolledAt)
            .all(),
        ).toMatchObject([
          { enrolledAt: 0, acknowledgedIndex: 41 },
          { enrolledAt: 42, acknowledgedIndex: null },
        ]);
        expect(db.select().from(selections).all()).toMatchObject([{ tip: 42 }]);
        expect(db.select().from(pendingChanges).all()).toEqual([]);
      }),
  );
  it.effect(
    'captures sparse Service changes for the right Organization only',
    () =>
      Effect.gen(function* () {
        const models: IAnyModels = profileService.models;
        const db = yield* openHarnessDb(
          makeResourceDbConfig({
            models,
            otherTables: serviceVersionRepoDbConfig.tables,
          }),
        );
        const address = { serviceName: 'users', serviceVersion: 1 };
        const key = { ...address, systemId: 'chatroom' };
        db.insert(serviceVersionRepoDbConfig.schema.materializationHead)
          .values({
            singletonId: 1,
            serviceIndex: 39,
            dispositionChainHash: 'f'.repeat(64),
          })
          .run();
        for (const aggregateId of ['acme', 'beacon']) {
          const [binding] = getServiceSelectionSubscriptions(profileSpec, {
            ...key,
            aggregateId,
            aggregateName: 'organization',
            aggregateVersion: 1,
          });
          if (!binding) throw new Error('Missing profile binding');
          yield* enrollServiceSelectionTx(db, binding);
        }
        for (const [serviceIndex, organizationId, userId, username] of [
          [40, 'acme', 'alice', 'alice'],
          [41, 'beacon', 'bob', 'bob'],
          [42, 'acme', 'alice', 'amber'],
          [43, 'beacon', 'bob', 'bob'],
        ] as const) {
          const result = yield* materializeService(db, {
            key,
            serviceRelease: profileService,
            mode: 'original',
            commitWithRecovery: identity,
            row: {
              ...address,
              kind: 'actor',
              actorName: 'system',
              actorVersion: 1,
              origin: 'system',
              commandName: 'saveProfile',
              contractVersion: 1,
              serviceIndex,
              id: `cmd_${serviceIndex}`,
              payload: JSON.stringify({ organizationId, userId, username }),
              outcome: null,
            },
          });
          expect(result?.outcome._tag).toBe('Success');
        }
        expect(
          db.select().from(selections).orderBy(selections.aggregateId).all(),
        ).toMatchObject([
          { aggregateId: 'acme', tip: 42 },
          { aggregateId: 'beacon', tip: 41 },
        ]);
        const pending = db
          .select()
          .from(pendingChanges)
          .orderBy(pendingChanges.sourceIndex)
          .all();
        expect(
          yield* Effect.forEach(pending, row =>
            selectionDbConfig.tables.pendingChanges.decodeRow(row),
          ),
        ).toMatchObject([
          {
            sourceIndex: 40,
            previousSourceIndex: 0,
            changes: { upserted: [{ id: 'pro_alice', username: 'alice' }] },
          },
          {
            sourceIndex: 41,
            previousSourceIndex: 0,
            changes: { upserted: [{ id: 'pro_bob', username: 'bob' }] },
          },
          {
            sourceIndex: 42,
            previousSourceIndex: 40,
            changes: { upserted: [{ id: 'pro_alice', username: 'amber' }] },
          },
        ]);
      }).pipe(
        Effect.provide(Layer.effectContext(managedRuntime.contextEffect)),
      ),
  );
});
