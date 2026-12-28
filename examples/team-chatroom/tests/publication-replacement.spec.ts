import { assert, describe, expect, it } from '@effect/vitest';
import { makeResourceDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { selectionCommandName } from '@zerospin/core/models/selectionInput';
import type { IAnyModels } from '@zerospin/core/models/types';
import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import {
  getAggregateSelectionSubscriptions,
  getServiceSelectionSubscriptions,
} from '@zerospin/core/system/selectionSubscriptions';
import { openHarnessDb } from '@zerospin/core/testing/systemHarness/openHarnessDb';
import * as sdk from '@zerospin/sdk';
import * as server from '@zerospin/sdk/server';
import * as Effect from 'effect/Effect';
import { identity } from 'effect/Function';
import * as Layer from 'effect/Layer';
import { afterAll } from 'vitest';

/* oxlint-disable eslint/no-restricted-imports -- Exercise both VersionRepos with the Team directory and Organization branch. */
import { readPage } from '../../../packages/owner-release-worker/src/AggregateVersionRepo/readPage.ts';
import { materializeCommandTx as materializeService } from '../../../packages/owner-release-worker/src/ServiceVersionRepo/materializeCommandTx.ts';
import { aggregateVersionRepoDbConfig } from '../../../packages/system-worker/src/AggregateVersionRepo/aggregateVersionRepoDbConfig.ts';
import { materializeCommandTx as materializeAggregate } from '../../../packages/system-worker/src/AggregateVersionRepo/materializeCommandTx.ts';
import { encodeSelectionPayload } from '../../../packages/system-worker/src/commandOperations/selectionDelivery.ts';
import { importBranchPage } from '../../../packages/system-worker/src/resourceBranch/importBranchPage.ts';
import { serviceVersionRepoDbConfig } from '../../../packages/system-worker/src/ServiceVersionRepo/serviceVersionRepoDbConfig.ts';
import { membershipV1 } from '../src/zerospin/models/membershipV1.ts';
import { teamInvitationV1 } from '../src/zerospin/models/teamInvitationV1.ts';
import { team } from '../src/zerospin/team.ts';
/* oxlint-enable eslint/no-restricted-imports */

import { membership, teamInvitation } from './selection/directoryImports.ts';
import { directory } from './selection/directoryV1.ts';
import { exposed } from './selection/exposedProfileV1.ts';
import { organization } from './selection/organizationV1.ts';
import { profileService, users } from './selection/profileServiceV1.ts';

const nextProfiles = server.upgradeService({
  branchFrom: profileService,
  version: 2,
});
const profile = sdk.importServiceSelection({
  service: users,
  serviceVersion: 2,
  actorName: 'memberProfiles',
  actorVersion: 1,
  namespace: 'newMembers',
  model: exposed,
});
const branch = server.upgradeAggregate({
  branchFrom: organization,
  version: 2,
  imports: { profile },
  actors: {
    system: server.makeActor({
      definition: server.defineAggregateActor({ name: 'system' }),
      version: 2,
      db: sdk.makeQueryDbVersion({ models: {} }),
      selections: {},
    }),
  },
});
const publisher = server.makeAggregate({
  definition: team,
  version: 2,
  actors: { directory },
  models: { membership: membershipV1, teamInvitation: teamInvitationV1 },
});
const search = server.makeService({
  definition: sdk.defineService({ name: 'search' }),
  version: 1,
  models: {},
  imports: { membership, teamInvitation },
});
const system = server.makeSystem({
  name: 'chatroom',
  aggregates: {
    organization: { releases: { 1: organization, 2: branch } },
    team: { releases: { 2: publisher } },
  },
  services: {
    users: { releases: { 1: profileService, 2: nextProfiles } },
    search: { releases: { 1: search } },
  },
});
const spec = server.makeSystemSpec({ system });
const { managedRuntime } = makeConfig({ system });
afterAll(() => managedRuntime.dispose());
const runtime = Layer.effectContext(managedRuntime.contextEffect);
const timestamp = { createdAt: new Date(0), updatedAt: new Date(0) };
const initial = {
  kind: 'actor',
  actorName: 'system',
  origin: 'selection',
  sourceIndex: 0,
  contractVersion: 1,
  outcome: null,
} as const;

describe('Replacing imported rows with an Initial selection', () => {
  it.effect(
    'clears a profile copied from a predecessor when the new Service publication is empty',
    () =>
      Effect.gen(function* () {
        const models: IAnyModels = branch.models;
        const open = openHarnessDb(
          makeResourceDbConfig({
            models,
            otherTables: aggregateVersionRepoDbConfig.tables,
          }),
        );
        const original = yield* open;
        const inherited = yield* open;
        for (const release of [organization, branch]) {
          const key = {
            systemId: system.name,
            aggregateName: 'organization',
            aggregateVersion: release.version,
            aggregateId: 'acme',
          };
          const [binding] = getServiceSelectionSubscriptions(spec, key);
          assert.isDefined(binding);
          const previous = release === organization;
          const row = {
            modelName: 'profile',
            id: 'pro_alice',
            version: 1,
            username: 'alice',
            ...timestamp,
          };
          const result = yield* materializeAggregate(
            previous ? original : inherited,
            {
              key,
              aggregateRelease: release,
              mode: 'original',
              commitWithRecovery: identity,
              row: {
                ...initial,
                ...key,
                id: previous ? 'cmd_first' : 'cmd_second',
                aggregateIndex: release.version,
                actorVersion: release.version,
                commandName: selectionCommandName(binding.namespace),
                payload: yield* encodeSelectionPayload(binding, {
                  _tag: 'Initial',
                  sourceIndex: 0,
                  changes: { upserted: previous ? [row] : [], deleted: [] },
                }),
              },
            },
          );
          expect(result?.outcome.result._tag).toBe('Success');
          if (previous) {
            importBranchPage(
              inherited,
              branch.models,
              null,
              readPage(original, organization, null),
              aggregateVersionRepoDbConfig.schema.materializationHead
                .aggregateIndex,
            );
            expect(
              inherited.select().from(profile.drizzleSchema).all(),
            ).toMatchObject([{ id: 'pro_alice' }]);
          }
        }
        expect(inherited.select().from(profile.drizzleSchema).all()).toEqual(
          [],
        );
      }).pipe(Effect.provide(runtime)),
  );

  it.effect('replaces just the publishing Team in a shared Service table', () =>
    Effect.gen(function* () {
      const models: IAnyModels = search.models;
      const db = yield* openHarnessDb(
        makeResourceDbConfig({
          models,
          otherTables: serviceVersionRepoDbConfig.tables,
        }),
      );
      for (const aggregateId of ['red', 'blue']) {
        for (const userId of ['alice', 'bob']) {
          db.insert(membership.drizzleSchema)
            .values(
              yield* membership.table.encodeRow({
                id: `mem_${aggregateId.length}:${aggregateId}mem_${userId}`,
                userId,
                aggregateId,
                resourceId: `mem_${userId}`,
                ...timestamp,
              }),
            )
            .run();
        }
      }
      const [binding] = getAggregateSelectionSubscriptions(spec, {
        systemId: system.name,
        aggregateName: 'team',
        aggregateId: 'red',
        aggregateVersion: 2,
      });
      assert.isDefined(binding);
      const key = {
        systemId: system.name,
        serviceName: 'search',
        serviceVersion: 1,
      };
      const result = yield* materializeService(db, {
        key,
        serviceRelease: search,
        mode: 'original',
        commitWithRecovery: identity,
        row: {
          ...initial,
          ...key,
          id: 'cmd_red',
          serviceIndex: 1,
          actorVersion: 1,
          commandName: 'importSelection_directory',
          payload: yield* encodeSelectionPayload(binding, {
            _tag: 'Initial',
            sourceIndex: 0,
            changes: {
              upserted: [
                {
                  modelName: 'membership',
                  id: 'mem_alice',
                  version: 1,
                  userId: 'alice',
                  ...timestamp,
                },
              ],
              deleted: [],
            },
          }),
        },
      });
      expect(result?.outcome.result._tag).toBe('Success');
      expect(result?.operations).toMatchObject([
        { operationName: 'delete', resourceId: 'mem_3:redmem_bob' },
      ]);
      expect(
        db
          .select()
          .from(membership.drizzleSchema)
          .all()
          .map(row => row.id)
          .sort(),
      ).toEqual([
        'mem_3:redmem_alice',
        'mem_4:bluemem_alice',
        'mem_4:bluemem_bob',
      ]);
    }).pipe(Effect.provide(runtime)),
  );
});
