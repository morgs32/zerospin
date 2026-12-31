import { assert, describe, expect, it } from '@effect/vitest';
import { makeContractReadDb } from '@zerospin/core/contracts/make/makeContractReadDb';
import { makeResourceDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { executeQuerySelection } from '@zerospin/core/models/reads/executeQuerySelection';
import { selectionCommandName } from '@zerospin/core/models/selectionInput';
import {
  resolveModels,
  visibleModels,
} from '@zerospin/core/models/selectionModels';
import type { IAnyModels } from '@zerospin/core/models/types';
import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import {
  getAggregateSelectionSubscriptions,
  getServiceSelectionSubscriptions,
} from '@zerospin/core/system/selectionSubscriptions';
import { System } from '@zerospin/core/system/System';
import { SystemSpecSchema } from '@zerospin/core/system/SystemSpecSchema';
import { openHarnessDb } from '@zerospin/core/testing/systemHarness/openHarnessDb';
import { makeQueryDbVersion, whereSource } from '@zerospin/sdk';
import * as server from '@zerospin/sdk/server';
import { makeSelectionFanoutQueue } from '@zerospin/system-worker/makeSelectionFanoutQueue/makeSelectionFanoutQueue';
import { sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import { identity } from 'effect/Function';
import * as Layer from 'effect/Layer';
import * as Schema from 'effect/Schema';
import { afterAll, vi } from 'vitest';

/* oxlint-disable eslint/no-restricted-imports -- Exercise both VersionRepos with the Team and Organization branches. */
import { readPage } from '../../../packages/owner-release-worker/src/AggregateVersionRepo/readPage.ts';
import { materializeCommandTx as materializeService } from '../../../packages/owner-release-worker/src/ServiceVersionRepo/materializeCommandTx.ts';
import { readPage as readServicePage } from '../../../packages/owner-release-worker/src/ServiceVersionRepo/readPage.ts';
import { aggregateVersionRepoDbConfig } from '../../../packages/system-worker/src/AggregateVersionRepo/aggregateVersionRepoDbConfig.ts';
import { materializeCommandTx as materializeAggregate } from '../../../packages/system-worker/src/AggregateVersionRepo/materializeCommandTx.ts';
import { encodeSelectionPayload } from '../../../packages/system-worker/src/commandOperations/selectionDelivery.ts';
import { ServiceVersionChains } from '../../../packages/system-worker/src/repoServices/ServiceVersionChains.ts';
import { importBranchPage } from '../../../packages/system-worker/src/resourceBranch/importBranchPage.ts';
import { serviceChainDbConfig } from '../../../packages/system-worker/src/ServiceChain/serviceChainDbConfig.ts';
import { serviceVersionRepoDbConfig } from '../../../packages/system-worker/src/ServiceVersionRepo/serviceVersionRepoDbConfig.ts';
import { teamInvitationV1 } from '../src/zerospin/models/teamInvitationV1.ts';
import { system as chatroom } from '../src/zerospin/system.ts';
import { teamV2 } from '../src/zerospin/teamV2.ts';
import { usersV1 } from '../src/zerospin/usersV1.ts';

/* oxlint-enable eslint/no-restricted-imports */
import { enrollFixtureSelection } from './selection/enrollFixtureSelection.ts';
import { evaluateAggregateSelectionBatch } from './selection/evaluateAggregateSelection.ts';
import { exposed as profile } from './selection/exposedProfileV1.ts';
import { inviteeSession } from './selection/inviteeSession.ts';
import { openSelectionAlarms } from './selection/openSelectionAlarms.ts';
import { organization } from './selection/organizationV1.ts';
import { organizationV2 } from './selection/organizationV2.ts';
import { pendingTeamV3 } from './selection/pendingTeamV3.ts';
import { pendingUsersV2 } from './selection/pendingUsersV2.ts';
import { profileService } from './selection/profileServiceV1.ts';
import { profileServiceV2 } from './selection/profileServiceV2.ts';
import { selectionExecution } from './selection/selectionExecution.ts';

vi.mock('cloudflare:workers', () => ({ env: {} }));

const system = server.makeSystem({
  name: 'chatroom',
  aggregates: {
    organization: { releases: { 1: organization, 2: organizationV2 } },
  },
  services: {
    users: { releases: { 1: profileService, 2: profileServiceV2 } },
  },
});
const spec = server.makeSystemSpec({ system });
const { managedRuntime: profiles } = makeConfig({ system });
afterAll(() => profiles.dispose());
const runtime = Layer.effectContext(profiles.contextEffect);
const timestamp = { createdAt: new Date(0), updatedAt: new Date(0) };
const initial = {
  kind: 'system',
  origin: 'selection',
  sourceIndex: 0,
  outcome: null,
} as const;

const replay = {
  mode: 'replay',
  retainedCommand: null,
  commitWithRecovery: identity,
} as const;
const initialCommand = {
  ...initial,
  id: 'cmd_initial',
  contractVersion: 1,
  outcome: { _tag: 'Success', success: null, finalizedAt: new Date(1) },
} as const;

describe('Initial selection replacement across source versions', () => {
  const isolatedOrganization = { ...organization };
  const organizationModels: IAnyModels = isolatedOrganization.models;
  const openOrganization = openHarnessDb(
    makeResourceDbConfig({
      models: organizationModels,
      subscriptions: isolatedOrganization.subscriptions,
      otherTables: aggregateVersionRepoDbConfig.tables,
    }),
  );
  const aliceProfile = {
    modelName: 'profile',
    version: 1,
    id: 'pro_alice',
    username: 'alice',
    ...timestamp,
  };

  it.effect.each([1, 2])(
    'replays a profile on Organization V1 only from its pinned Users release (Users V%i)',
    serviceVersion =>
      Effect.gen(function* () {
        const key = {
          systemId: system.name,
          aggregateName: 'organization',
          aggregateId: 'acme',
          aggregateVersion: 1,
        };
        const [binding] = getServiceSelectionSubscriptions(spec, key);
        assert.isDefined(binding);
        const db = yield* openOrganization;
        const result = yield* materializeAggregate(db, {
          ...replay,
          key,
          aggregateRelease: isolatedOrganization,
          row: {
            ...initialCommand,
            aggregateName: key.aggregateName,
            aggregateId: key.aggregateId,
            aggregateVersion: key.aggregateVersion,
            aggregateIndex: 1,
            commandName: selectionCommandName(binding.namespace),
            payload: yield* encodeSelectionPayload(
              { ...binding, serviceVersion },
              {
                _tag: 'Initial',
                sourceIndex: 0,
                changes: { upserted: [aliceProfile], deleted: [] },
              },
            ),
          },
        });
        const rows = yield* executeQuerySelection({
          db,
          ...isolatedOrganization,
          selection: makeQueryDbVersion(isolatedOrganization).findMany(profile),
        });
        if (serviceVersion === 1) {
          expect(result?.outcome._tag).toBe('Success');
          expect(rows).toEqual([
            { id: 'pro_alice', username: 'alice', ...timestamp },
          ]);
        } else {
          expect(result?.outcome).toMatchObject({
            failure: { code: 'aggregate-contract-unsupported' },
          });
          expect(result?.operations).toEqual([]);
          expect(rows).toEqual([]);
        }
      }).pipe(
        Effect.provideService(System, {
          name: system.name,
          aggregates: {
            organization: { releases: { 1: isolatedOrganization } },
          },
          services: {},
        }),
        Effect.provide(runtime),
      ),
  );

  it.effect(
    'replaces the successor’s prior profile rows without erasing the predecessor’s selection',
    () =>
      Effect.gen(function* () {
        expect(Schema.is(SystemSpecSchema)(spec)).toBe(true);
        const original = yield* openOrganization;
        const successor = yield* openOrganization;
        for (const release of [organization, organizationV2]) {
          const key = {
            systemId: system.name,
            aggregateName: 'organization',
            aggregateVersion: release.version,
            aggregateId: 'acme',
          };
          const [binding] = getServiceSelectionSubscriptions(spec, key);
          assert.isDefined(binding);
          const previous = release === organization;
          const result = yield* materializeAggregate(
            previous ? original : successor,
            {
              key,
              aggregateRelease: release,
              mode: 'original',
              commitWithRecovery: identity,
              row: {
                ...initial,
                aggregateName: key.aggregateName,
                aggregateId: key.aggregateId,
                aggregateVersion: key.aggregateVersion,
                id: previous ? 'cmd_first' : 'cmd_second',
                aggregateIndex: release.version,
                contractVersion: binding.aggregateVersion,
                commandName: selectionCommandName(binding.namespace),
                payload: yield* encodeSelectionPayload(binding, {
                  _tag: 'Initial',
                  sourceIndex: 0,
                  changes: {
                    upserted: previous ? [aliceProfile] : [],
                    deleted: [],
                  },
                }),
              },
            },
          );
          assert.isDefined(result);
          expect(result.outcome._tag).toBe('Success');
          if (previous) {
            // Seed the successor with prior rows to exercise snapshot replacement.
            importBranchPage(
              successor,
              visibleModels(organizationV2),
              null,
              readPage(original, organization, null),
              aggregateVersionRepoDbConfig.schema.materializationHead
                .aggregateIndex,
            );
            expect(
              successor.select().from(profile.drizzleSchema).all(),
            ).toMatchObject([{ id: 'pro_alice' }]);
          } else {
            // Organization V1 shares the command history but still reads Users V1.
            const {
              dispositionChainHash: _hash,
              operations: _ops,
              ...admitted
            } = result;
            const replayed = yield* materializeAggregate(original, {
              key: { ...key, aggregateVersion: 1 },
              aggregateRelease: organization,
              ...replay,
              row: admitted,
            });
            expect(replayed?.outcome).toMatchObject({
              _tag: 'Failure',
              finalizedAt: result.outcome.finalizedAt,
              failure: { code: 'aggregate-contract-unsupported' },
            });
            expect(replayed?.operations).toEqual([]);
            expect(
              original.select().from(profile.drizzleSchema).all(),
            ).toMatchObject([{ id: 'pro_alice' }]);
          }
        }
        expect(successor.select().from(profile.drizzleSchema).all()).toEqual(
          [],
        );
      }).pipe(Effect.provide(runtime)),
  );

  const noHistory = { getRepo: () => Effect.die('Unexpected history lookup') };
  const repinned = server.makeSystem({
    ...chatroom,
    aggregates: {
      ...chatroom.aggregates,
      team: {
        releases: { ...chatroom.aggregates.team.releases, 3: pendingTeamV3 },
      },
    },
    services: { users: { releases: { 1: usersV1, 2: pendingUsersV2 } } },
  });
  const registered = server.makeSystemSpec({ system: repinned });
  const { managedRuntime } = makeConfig({ system: repinned });
  afterAll(() => managedRuntime.dispose());

  const bob = {
    id: 'inv_bob',
    modelName: 'teamInvitation',
    version: 1,
    requestedByUserId: 'admin',
    targetUserId: 'bob',
    targetEmail: null,
    role: 'member',
    status: 'pending',
    expiresAt: Number.MAX_SAFE_INTEGER,
    respondedByUserId: null,
    ...timestamp,
  } as const;
  const alice = {
    ...bob,
    id: 'inv_alice',
    targetUserId: 'alice',
    status: 'revoked',
  } as const;
  const cyd = { ...bob, id: 'inv_cyd', targetUserId: 'cyd' } as const;
  // Blue's original ID also addresses Red's Bob in storage.
  const blueId = 'inv_3:red:inv_bob';
  const bea = { ...bob, id: blueId, targetUserId: 'bea' } as const;

  const isolatedUsers = { ...usersV1 };
  const usersModels: IAnyModels = isolatedUsers.models;
  const openUsers = openHarnessDb(
    makeResourceDbConfig({
      models: usersModels,
      subscriptions: isolatedUsers.subscriptions,
      otherTables: serviceVersionRepoDbConfig.tables,
    }),
  );

  it.effect.each([1, 2])(
    'replays an invitation on Users V1 only from its pinned Team Actor (Actor V%i)',
    actorVersion =>
      Effect.gen(function* () {
        const source = {
          systemId: repinned.name,
          aggregateName: 'team',
          aggregateVersion: 2,
          aggregateId: 'red',
        };
        const [binding] = getAggregateSelectionSubscriptions(
          registered,
          source,
        );
        assert.isDefined(binding);
        const key = {
          systemId: repinned.name,
          serviceName: 'users',
          serviceVersion: 1,
        };
        const db = yield* openUsers;
        const result = yield* materializeService(db, {
          ...replay,
          key,
          serviceRelease: isolatedUsers,
          row: {
            ...initialCommand,
            serviceName: key.serviceName,
            serviceVersion: key.serviceVersion,
            serviceIndex: 1,
            commandName: selectionCommandName(binding.namespace),
            payload: yield* encodeSelectionPayload(
              { ...binding, actorVersion },
              {
                _tag: 'Initial',
                sourceIndex: 0,
                changes: { upserted: [bob], deleted: [] },
              },
            ),
          },
        });
        const directory = makeQueryDbVersion(isolatedUsers);
        const rows = yield* executeQuerySelection({
          db,
          ...isolatedUsers,
          selection: directory.findMany(teamInvitationV1),
        });
        if (actorVersion === 1) {
          expect(result?.outcome._tag).toBe('Success');
          expect(rows).toEqual([{ aggregateId: 'red', resource: bob }]);
          expect(
            yield* executeQuerySelection({
              db,
              ...isolatedUsers,
              selection: directory.findFirst(teamInvitationV1, {
                where: whereSource(teamInvitationV1, {
                  aggregateId: 'red',
                  id: bob.id,
                }),
              }),
            }),
          ).toEqual({ aggregateId: 'red', resource: bob });
        } else {
          expect(result?.outcome).toMatchObject({
            failure: { code: 'service-contract-unsupported' },
          });
          expect(result?.operations).toEqual([]);
          expect(rows).toEqual([]);
        }
      }).pipe(
        Effect.provideService(System, {
          name: repinned.name,
          aggregates: {},
          services: { users: { releases: { 1: isolatedUsers } } },
        }),
        Effect.provide(Layer.effectContext(managedRuntime.contextEffect)),
      ),
  );

  // 1. Branch Users with both Team copies from the old pin.
  // 2. Switch Blue and commit two changes on Red while its baseline waits.
  // 3. Abort Red's first apply, retry it and observe each following commit.
  it.effect(
    'replaces one Team’s invitations atomically before applying later changes',
    () =>
      Effect.gen(function* () {
        const key = { systemId: repinned.name, serviceName: 'users' };
        const db = yield* openHarnessDb(serviceChainDbConfig);
        const chain = { db, key, registered, commitWithRecovery: identity };
        const original = yield* openUsers;

        const openPublisher = Effect.fn(function* (props: {
          release: typeof teamV2 | typeof pendingTeamV3;
          aggregateId: string;
          offers: readonly (typeof teamInvitationV1.table.codec.Type)[];
          execution: ReturnType<typeof selectionExecution>;
        }) {
          const { release, aggregateId, offers, execution } = props;
          const source = {
            systemId: key.systemId,
            aggregateName: 'team',
            aggregateVersion: release.version,
            aggregateId,
          };
          const [binding] = getAggregateSelectionSubscriptions(
            registered,
            source,
          );
          assert.isDefined(binding);
          const models: IAnyModels = release.models;
          const repo = yield* openHarnessDb(
            makeResourceDbConfig({
              models,
              otherTables: aggregateVersionRepoDbConfig.tables,
            }),
          );
          for (const offer of offers) {
            repo
              .insert(teamInvitationV1.drizzleSchema)
              .values(yield* teamInvitationV1.table.encodeRow(offer))
              .run();
          }
          yield* enrollFixtureSelection(repo, binding, release);
          const queue = makeSelectionFanoutQueue({
            db: repo,
            recoveryRegistry: (yield* openSelectionAlarms).recoveryRegistry,
            admitAggregateSelection: delivery =>
              evaluateAggregateSelectionBatch({
                ...chain,
                executeCommandOutbox: execution.executeCommandOutbox,
                delivery: { source, ...delivery },
              }).pipe(Effect.provideService(ServiceVersionChains, noHistory)),
          });
          const [subscriber] = queue.due();
          assert.isDefined(subscriber);
          return { repo, source, queue, subscriber };
        });

        // 1 — Each Team publishes the same two original IDs.
        const previous = selectionExecution({
          db,
          key,
          managedRuntime,
          repo: original,
          serviceRelease: usersV1,
        });
        for (const aggregateId of ['red', 'blue']) {
          const { queue, subscriber } = yield* openPublisher({
            aggregateId,
            release: teamV2,
            offers: [alice, bob],
            execution: previous,
          });
          yield* queue.deliver(subscriber);
        }
        const users = yield* openUsers;
        importBranchPage(
          users,
          visibleModels(pendingUsersV2),
          null,
          readServicePage(original, usersV1, null),
          serviceVersionRepoDbConfig.schema.materializationHead.serviceIndex,
        );
        const reads = makeContractReadDb({
          db: users,
          ...resolveModels(pendingUsersV2),
        });
        const invitations = reads
          .findMany(teamInvitationV1, { orderBy: { id: 'asc' } })
          .pipe(
            Effect.map(rows => ({
              red: rows
                .filter(row => row.aggregateId === 'red')
                .map(row => row.resource),
              blue: rows
                .filter(row => row.aggregateId === 'blue')
                .map(row => row.resource),
            })),
          );
        expect(yield* invitations).toEqual({
          red: [alice, bob],
          blue: [alice, bob],
        });
        const visible: Effect.Success<typeof invitations>[] = [];
        const execution = selectionExecution({
          db,
          key,
          managedRuntime,
          repo: users,
          serviceRelease: pendingUsersV2,
          afterApply: invitations.pipe(
            Effect.map(rows => void visible.push(rows)),
          ),
        });

        // 2 — Enrollment freezes Red's pending invitations while Blue switches.
        const red = yield* openPublisher({
          aggregateId: 'red',
          release: pendingTeamV3,
          offers: [alice, bob, cyd],
          execution,
        });
        const blue = yield* openPublisher({
          aggregateId: 'blue',
          release: pendingTeamV3,
          offers: [alice, bob, bea],
          execution,
        });
        expect(yield* blue.queue.deliver(blue.subscriber)).toBe(0);
        const mixed = { red: [alice, bob], blue: [bea, bob] };
        expect(yield* invitations).toEqual(mixed);
        const ambiguous = yield* Effect.exit(
          reads.findFirst(teamInvitationV1, { where: { id: { eq: blueId } } }),
        );
        expect(Exit.findDefect(ambiguous)).toMatchObject({
          success: {
            message: expect.stringContaining(
              'whereSource(model, { aggregateId, id })',
            ),
          },
        });
        expect(
          yield* reads.findFirst(teamInvitationV1, {
            where: whereSource(teamInvitationV1, {
              aggregateId: 'blue',
              id: blueId,
            }),
            columns: { id: true },
          }),
        ).toEqual({ id: blueId });

        for (const [aggregateIndex, userId] of [
          [1, 'bob'],
          [2, 'cyd'],
        ] as const) {
          const result = yield* materializeAggregate(red.repo, {
            key: red.source,
            aggregateRelease: pendingTeamV3,
            mode: 'original',
            commitWithRecovery: identity,
            row: {
              aggregateName: red.source.aggregateName,
              aggregateId: red.source.aggregateId,
              aggregateVersion: red.source.aggregateVersion,
              id: `cmd_${userId}`,
              aggregateIndex,
              ...inviteeSession(red.source.aggregateId, userId),
              contractVersion: 1,
              commandName: 'declineInvitation',
              outcome: null,
              payload: JSON.stringify({
                invitationId: `inv_${userId}`,
                userId,
              }),
            },
          });
          expect(result?.outcome).toMatchObject({
            _tag: 'Success',
            success: null,
          });
        }

        // 3 — Publication is inside the same transaction as the insert and removal.
        users.run(sql`CREATE TRIGGER interrupt_replacement BEFORE INSERT ON serviceVersionChainOutbox
          BEGIN SELECT RAISE(ABORT, 'interrupt replacement'); END`);
        const interrupted = yield* Effect.exit(
          red.queue.deliver(red.subscriber),
        );
        expect(Exit.findDefect(interrupted)).toMatchObject({
          success: {
            cause: {
              message: expect.stringContaining('interrupt replacement'),
            },
          },
        });
        expect(yield* invitations).toEqual(mixed);
        users.run(sql`DROP TRIGGER interrupt_replacement`);

        expect(yield* red.queue.deliver(red.subscriber)).toBe(0);
        expect(yield* red.queue.deliver(red.subscriber)).toBe(2);
        expect(visible).toEqual([
          mixed,
          { ...mixed, red: [bob, cyd] },
          { ...mixed, red: [cyd] },
          { ...mixed, red: [] },
        ]);
        expect(execution.applied).toMatchObject([
          { sourceIndex: 0, serviceIndex: 3 },
          {
            sourceIndex: 0,
            serviceIndex: 4,
            operations: [
              { operationName: 'create' },
              { operationName: 'delete' },
            ],
          },
          { sourceIndex: 1, serviceIndex: 5 },
          { sourceIndex: 2, serviceIndex: 6 },
        ]);
      }).pipe(
        Effect.provide(Layer.effectContext(managedRuntime.contextEffect)),
      ),
  );
});
