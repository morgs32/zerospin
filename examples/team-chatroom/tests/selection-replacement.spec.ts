import { assert, describe, expect, it } from '@effect/vitest';
import { makeContractReadDb } from '@zerospin/core/contracts/make/makeContractReadDb';
import { makeResourceDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { selectionCommandName } from '@zerospin/core/models/selectionInput';
import type { IAnyModels } from '@zerospin/core/models/types';
import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import {
  getAggregateSelectionSubscriptions,
  getServiceSelectionSubscriptions,
} from '@zerospin/core/system/selectionSubscriptions';
import { openHarnessDb } from '@zerospin/core/testing/systemHarness/openHarnessDb';
import * as server from '@zerospin/sdk/server';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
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
/* oxlint-enable eslint/no-restricted-imports */

import { directorySearchV1 } from './selection/directorySearchV1.ts';
import { directorySearchV2 } from './selection/directorySearchV2.ts';
import { directoryTeamV2 } from './selection/directoryTeamV2.ts';
import { directoryTeamV3 } from './selection/directoryTeamV3.ts';
import { organization } from './selection/organizationV1.ts';
import { organizationV2 } from './selection/organizationV2.ts';
import { profileService } from './selection/profileServiceV1.ts';
import { profileServiceV2 } from './selection/profileServiceV2.ts';

const system = server.makeSystem({
  name: 'chatroom',
  aggregates: {
    organization: { releases: { 1: organization, 2: organizationV2 } },
    team: { releases: { 2: directoryTeamV2, 3: directoryTeamV3 } },
  },
  services: {
    users: { releases: { 1: profileService, 2: profileServiceV2 } },
    search: { releases: { 1: directorySearchV1, 2: directorySearchV2 } },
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
  outcome: null,
} as const;

describe('Initial selection replacement across source versions', () => {
  it.effect(
    'clears the branched Organization profile without erasing the predecessor’s selection',
    () =>
      Effect.gen(function* () {
        const models: IAnyModels = organizationV2.models;
        const open = openHarnessDb(
          makeResourceDbConfig({
            models,
            otherTables: aggregateVersionRepoDbConfig.tables,
          }),
        );
        const original = yield* open;
        const inherited = yield* open;
        for (const release of [organization, organizationV2]) {
          const key = {
            systemId: system.name,
            aggregateName: 'organization',
            aggregateVersion: release.version,
            aggregateId: 'acme',
          };
          const [binding] = getServiceSelectionSubscriptions(spec, key);
          assert.isDefined(binding);
          const actorVersion =
            spec.aggregates.organization?.releases[release.version]?.actors
              .system;
          assert.isDefined(actorVersion);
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
                contractVersion: binding.aggregateVersion,
                actorVersion,
                commandName: selectionCommandName(binding.namespace),
                payload: yield* encodeSelectionPayload(binding, {
                  _tag: 'Initial',
                  sourceIndex: 0,
                  changes: { upserted: previous ? [row] : [], deleted: [] },
                }),
              },
            },
          );
          assert.isDefined(result);
          expect(result.outcome._tag).toBe('Success');
          if (previous) {
            importBranchPage(
              inherited,
              organizationV2.models,
              null,
              readPage(original, organization, null),
              aggregateVersionRepoDbConfig.schema.materializationHead
                .aggregateIndex,
            );
            expect(
              inherited
                .select()
                .from(
                  organizationV2.subscriptions.members.profile.drizzleSchema,
                )
                .all(),
            ).toMatchObject([{ id: 'pro_alice' }]);
          } else {
            // Organization V1 shares the command history but still reads Users V1.
            const replayed = yield* materializeAggregate(original, {
              key: { ...key, aggregateVersion: 1 },
              aggregateRelease: organization,
              mode: 'replay',
              retainedCommand: null,
              commitWithRecovery: identity,
              row: result,
            });
            expect(replayed?.outcome).toMatchObject({
              _tag: 'Failure',
              finalizedAt: result.outcome.finalizedAt,
              failure: { code: 'aggregate-contract-unsupported' },
            });
            expect(replayed?.operations).toEqual([]);
            expect(
              original
                .select()
                .from(organization.subscriptions.members.profile.drizzleSchema)
                .all(),
            ).toMatchObject([{ id: 'pro_alice' }]);
          }
        }
        expect(
          inherited
            .select()
            .from(organizationV2.subscriptions.members.profile.drizzleSchema)
            .all(),
        ).toEqual([]);
      }).pipe(Effect.provide(runtime)),
  );

  it.effect(
    'replaces rows only for the subscribed Team instance and version',
    () =>
      Effect.gen(function* () {
        const { membership } = directorySearchV1.subscriptions.directory;
        const models: IAnyModels = directorySearchV1.models;
        const open = openHarnessDb(
          makeResourceDbConfig({
            models,
            otherTables: serviceVersionRepoDbConfig.tables,
          }),
        );
        const db = yield* open;
        // Blue's original membership ID also addresses Red's Alice in storage.
        const blueId = 'mem_3:red:mem_alice';
        for (const aggregateId of ['red', 'blue']) {
          for (const userId of ['alice', 'bob']) {
            db.insert(membership.drizzleSchema)
              .values(
                yield* membership.table.encodeRow({
                  id: membership.whereSource({
                    aggregateId,
                    id:
                      aggregateId === 'blue' && userId === 'bob'
                        ? blueId
                        : `mem_${userId}`,
                  }).id.eq,
                  userId,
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
          serviceRelease: directorySearchV1,
          mode: 'original',
          commitWithRecovery: identity,
          row: {
            ...initial,
            ...key,
            id: 'cmd_red',
            serviceIndex: 1,
            contractVersion: binding.serviceVersion,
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
        assert.isDefined(result);
        expect(result.outcome._tag).toBe('Success');
        expect(result.operations).toMatchObject([{ operationName: 'delete' }]);
        const reads = makeContractReadDb({
          db,
          models: directorySearchV1.models,
        });
        const members = yield* reads.findMany(membership, {
          orderBy: { createdAt: 'desc' },
        });
        expect(
          members
            .map(({ aggregateId, resource }) => [aggregateId, resource.id])
            .sort(),
        ).toEqual([
          ['blue', blueId],
          ['blue', 'mem_alice'],
          ['red', 'mem_alice'],
        ]);
        const ambiguous = yield* Effect.exit(
          reads.findFirst(membership, { where: { id: { eq: blueId } } }),
        );
        expect(Exit.findDefect(ambiguous)).toMatchObject({
          success: {
            message: expect.stringContaining(
              'whereSource({ aggregateId, id })',
            ),
          },
        });
        expect(
          yield* reads.findFirst(membership, {
            where: membership.whereSource({
              aggregateId: 'blue',
              id: blueId,
            }),
            columns: { id: true },
          }),
        ).toEqual({ id: blueId });

        const rebuilt = yield* open;
        const replayed = yield* materializeService(rebuilt, {
          key: { ...key, serviceVersion: 2 },
          serviceRelease: directorySearchV2,
          mode: 'replay',
          retainedCommand: null,
          commitWithRecovery: identity,
          row: result,
        });
        expect(replayed?.outcome).toMatchObject({
          _tag: 'Failure',
          finalizedAt: result.outcome.finalizedAt,
          failure: { code: 'service-contract-unsupported' },
        });
        expect(replayed?.operations).toEqual([]);
        expect(rebuilt.select().from(membership.drizzleSchema).all()).toEqual(
          [],
        );
      }).pipe(Effect.provide(runtime)),
  );
});
