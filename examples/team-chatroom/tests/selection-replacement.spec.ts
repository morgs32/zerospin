import { assert, describe, expect, it } from '@effect/vitest';
import { makeContractReadDb } from '@zerospin/core/contracts/make/makeContractReadDb';
import { makeResourceDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { executeQuerySelection } from '@zerospin/core/models/reads/executeQuerySelection';
import {
  aggregateSelectionKey,
  resolveModels,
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
import {
  aggregateChainDbConfig,
  readAdmittedAggregateCommand,
} from '@zerospin/system-worker/nativeAggregateSystem';
import { AggregateVersionChains } from '@zerospin/system-worker/repoServices/AggregateVersionChains';
import { sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import { identity } from 'effect/Function';
import * as Layer from 'effect/Layer';
import * as Schema from 'effect/Schema';
import { afterAll, vi } from 'vitest';

/* oxlint-disable eslint/no-restricted-imports -- Exercise both VersionRepos through their replay materialization. */
import { materializeCommandTx as materializeService } from '../../../packages/owner-release-worker/src/ServiceVersionRepo/materializeCommandTx.ts';
import { admitServiceSelection } from '../../../packages/system-worker/src/AggregateChain/admitServiceSelection.ts';
import { aggregateVersionRepoDbConfig } from '../../../packages/system-worker/src/AggregateVersionRepo/aggregateVersionRepoDbConfig.ts';
import { materializeCommandTx as materializeAggregate } from '../../../packages/system-worker/src/AggregateVersionRepo/materializeCommandTx.ts';
import { ServiceVersionChains } from '../../../packages/system-worker/src/repoServices/ServiceVersionChains.ts';
import { admitAggregateSelectionBatch } from '../../../packages/system-worker/src/ServiceChain/admitAggregateSelection.ts';
import { serviceChainDbConfig } from '../../../packages/system-worker/src/ServiceChain/serviceChainDbConfig.ts';
import { serviceVersionRepoDbConfig } from '../../../packages/system-worker/src/ServiceVersionRepo/serviceVersionRepoDbConfig.ts';
import { teamInvitationV1 } from '../src/zerospin/models/teamInvitationV1.ts';
import { system as chatroom } from '../src/zerospin/system.ts';
import { teamV2 } from '../src/zerospin/teamV2.ts';
import { usersV1 } from '../src/zerospin/usersV1.ts';

/* oxlint-enable eslint/no-restricted-imports */
import { enrollFixtureSelection } from './selection/enrollFixtureSelection.ts';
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
const replay = {
  mode: 'replay',
  retainedCommand: null,
  commitWithRecovery: identity,
} as const;
const initialCommand = {
  origin: 'subscription',
  id: 'cmd_initial',
  contractVersion: 1,
  sourceIndex: 0,
  commandName: 'startSubscription',
  admittedAt: new Date(1),
} as const;

describe('Initial selection replacement across source versions', () => {
  const organizationModels: IAnyModels = organization.models;
  const openOrganization = openHarnessDb(
    makeResourceDbConfig({
      models: organizationModels,
      subscriptions: organization.subscriptions,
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
          aggregateRelease: organization,
          row: {
            ...initialCommand,
            aggregateName: key.aggregateName,
            aggregateId: key.aggregateId,
            aggregateIndex: 1,
            publisherName: binding.serviceName,
            publisherVersion: serviceVersion,
            payload: { subscription: binding.actorName, rows: [aliceProfile] },
          },
        });
        const rows = yield* executeQuerySelection({
          db,
          ...organization,
          selection: makeQueryDbVersion(organization).findMany(profile),
        });
        if (serviceVersion === 1) {
          expect(result?.outcome._tag).toBe('Success');
          expect(rows).toEqual([
            { id: 'pro_alice', username: 'alice', ...timestamp },
          ]);
        } else {
          expect(result?.outcome).toEqual({
            _tag: 'Success',
            success: null,
            finalizedAt: initialCommand.admittedAt,
          });
          expect(result?.operations).toEqual([]);
          expect(rows).toEqual([]);
        }
      }).pipe(
        Effect.provideService(System, {
          name: system.name,
          aggregates: {
            organization: { releases: { 1: organization } },
          },
          services: {},
        }),
        Effect.provide(runtime),
      ),
  );

  it.effect(
    'ignores every Users V1 update on the rebuilt Organization, then replaces its profile scope',
    () =>
      Effect.gen(function* () {
        expect(Schema.is(SystemSpecSchema)(spec)).toBe(true);
        const original = yield* openOrganization;
        const openRebuild = openHarnessDb(
          makeResourceDbConfig({
            models: organizationModels,
            subscriptions: organizationV2.subscriptions,
            otherTables: aggregateVersionRepoDbConfig.tables,
          }),
        );
        const rebuilt = yield* openRebuild;
        const seeded = yield* openRebuild;
        const stale = {
          id: 'pro_stale',
          username: 'stale',
          ...timestamp,
        } as const;
        seeded
          .insert(profile.drizzleSchema)
          .values(yield* profile.table.encodeRow(stale))
          .run();
        const key = {
          systemId: system.name,
          aggregateName: 'organization',
          aggregateId: 'acme',
        };
        const chain = yield* openHarnessDb(aggregateChainDbConfig);
        const { commandProgress, commands } = aggregateChainDbConfig.schema;
        chain
          .insert(commandProgress)
          .values({
            singleton: 1,
            aggregateName: key.aggregateName,
            admittedThroughIndex: 0,
            finalizedThroughIndex: 0,
            compactedThroughIndex: 0,
            lastUuidV7: null,
          })
          .run();
        const admissions = [
          [
            1,
            {
              _tag: 'Initial',
              previousEndCommandId: null,
              sourceIndex: 0,
              changes: { upserted: [aliceProfile], deleted: [] },
            },
          ],
          [
            1,
            {
              _tag: 'Delta',
              sourceIndex: 1,
              previousSourceIndex: 0,
              changes: {
                upserted: [{ ...aliceProfile, username: 'alice-v1' }],
                deleted: [],
              },
            },
          ],
          [
            2,
            {
              _tag: 'Initial',
              previousEndCommandId: null,
              sourceIndex: 0,
              changes: { upserted: [], deleted: [] },
            },
          ],
          [
            1,
            {
              _tag: 'Delta',
              sourceIndex: 2,
              previousSourceIndex: 1,
              changes: {
                upserted: [{ ...aliceProfile, username: 'alice-late' }],
                deleted: [],
              },
            },
          ],
        ] as const;
        for (const [version, input] of admissions) {
          const [binding] = getServiceSelectionSubscriptions(spec, {
            ...key,
            aggregateVersion: version,
          });
          assert.isDefined(binding);
          const { destinationIndex } = yield* admitServiceSelection({
            db: chain,
            key,
            registered: spec,
            commitWithRecovery: identity,
            delivery: {
              source: {
                systemId: key.systemId,
                serviceName: 'users',
                serviceVersion: version,
              },
              binding,
              input,
            },
          });
          const command = chain
            .select()
            .from(commands)
            .all()
            .find(record => record.aggregateIndex === destinationIndex);
          assert.isDefined(command);
          const row = readAdmittedAggregateCommand(command, key);
          assert(row.origin === 'subscription');
          const predecessor = yield* materializeAggregate(original, {
            ...replay,
            key: { ...key, aggregateVersion: 1 },
            aggregateRelease: organization,
            row,
          });
          const successor = yield* materializeAggregate(rebuilt, {
            ...replay,
            key: { ...key, aggregateVersion: 2 },
            aggregateRelease: organizationV2,
            row,
          });
          expect(predecessor?.outcome._tag).toBe('Success');
          expect(successor?.outcome._tag).toBe('Success');
          if (row.publisherVersion === 1) {
            expect(successor?.operations).toEqual([]);
            expect(rebuilt.select().from(profile.drizzleSchema).all()).toEqual(
              [],
            );
          } else {
            expect(predecessor?.operations).toEqual([]);
            expect(successor?.operations).toEqual([]);
          }
          const replacement = yield* materializeAggregate(seeded, {
            ...replay,
            key: { ...key, aggregateVersion: 2 },
            aggregateRelease: organizationV2,
            row,
          });
          if (row.publisherVersion === 2) {
            expect(replacement?.operations).toMatchObject([
              { operationName: 'delete' },
            ]);
          } else {
            expect(replacement?.operations).toEqual([]);
            expect(
              seeded.select().from(profile.drizzleSchema).all(),
            ).toMatchObject(row.aggregateIndex < 3 ? [{ id: stale.id }] : []);
          }
        }
        expect(
          original.select().from(profile.drizzleSchema).all(),
        ).toMatchObject([{ id: 'pro_alice', username: 'alice-late' }]);
        expect(rebuilt.select().from(profile.drizzleSchema).all()).toEqual([]);
        expect(seeded.select().from(profile.drizzleSchema).all()).toEqual([]);
      }).pipe(
        Effect.provideService(AggregateVersionChains, noHistory),
        Effect.provide(runtime),
      ),
  );

  const noHistory = { getRepo: () => Effect.die('Unexpected history lookup') };
  const repinned = server.makeSystem({
    ...chatroom,
    aggregates: {
      ...chatroom.aggregates,
      team: {
        scheduleDispatcher: 2,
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

  const usersModels: IAnyModels = usersV1.models;
  const openUsers = openHarnessDb(
    makeResourceDbConfig({
      models: usersModels,
      subscriptions: usersV1.subscriptions,
      otherTables: serviceVersionRepoDbConfig.tables,
    }),
  );

  it.effect.each([2, 3])(
    'replays an invitation on Users V1 only from its pinned Team release (Team V%i)',
    aggregateVersion =>
      Effect.gen(function* () {
        const source = {
          systemId: repinned.name,
          aggregateName: 'team',
          aggregateVersion,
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
          serviceRelease: usersV1,
          row: {
            ...initialCommand,
            serviceName: key.serviceName,
            serviceIndex: 1,
            publisherName: binding.aggregateName,
            publisherVersion: binding.aggregateVersion,
            payload: {
              subscription: binding.actorName,
              sourceAggregateId: binding.aggregateId,
              rows: [bob],
            },
          },
        });
        const directory = makeQueryDbVersion(usersV1);
        const rows = yield* executeQuerySelection({
          db,
          ...usersV1,
          selection: directory.findMany(teamInvitationV1),
        });
        if (aggregateVersion === 2) {
          expect(result?.outcome._tag).toBe('Success');
          expect(rows).toEqual([{ aggregateId: 'red', resource: bob }]);
          expect(
            yield* executeQuerySelection({
              db,
              ...usersV1,
              selection: directory.findFirst(teamInvitationV1, {
                where: whereSource(teamInvitationV1, {
                  aggregateId: 'red',
                  id: bob.id,
                }),
              }),
            }),
          ).toEqual({ aggregateId: 'red', resource: bob });
        } else {
          expect(result?.outcome).toEqual({
            _tag: 'Success',
            success: null,
            finalizedAt: initialCommand.admittedAt,
          });
          expect(result?.operations).toEqual([]);
          expect(rows).toEqual([]);
        }
      }).pipe(
        Effect.provideService(System, {
          name: repinned.name,
          aggregates: {},
          services: { users: { releases: { 1: usersV1 } } },
        }),
        Effect.provide(Layer.effectContext(managedRuntime.contextEffect)),
      ),
  );

  // 1. Rebuild Users from both Teams’ retained updates under the new pin.
  // 2. Apply Blue’s snapshot and commit two changes on Red while its snapshot waits.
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
        }) {
          const { release, aggregateId, offers } = props;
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
              admitAggregateSelectionBatch({
                ...chain,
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
          });
          yield* queue.deliver(subscriber);
          yield* previous.executeCommandOutbox.drain();
        }
        const emptyRepo = yield* openUsers;
        const emptyReads = makeContractReadDb({
          db: emptyRepo,
          ...resolveModels(pendingUsersV2),
        });
        const emptyExecution = selectionExecution({
          db,
          key,
          managedRuntime,
          repo: emptyRepo,
          serviceRelease: pendingUsersV2,
        });
        for (const index of [1, 2]) {
          yield* emptyExecution.executeCommandOutbox.drain(index);
          expect(yield* emptyReads.findMany(teamInvitationV1)).toEqual([]);
        }
        expect(emptyExecution.applied).toMatchObject([
          { serviceIndex: 1, operations: [] },
          { serviceIndex: 2, operations: [] },
        ]);

        const users = yield* openUsers;
        // Seed a stale row in Red's scope so the new snapshot must delete it.
        users
          .insert(teamInvitationV1.drizzleSchema)
          .values(
            yield* teamInvitationV1.table.encodeRow({
              ...alice,
              id: aggregateSelectionKey(teamInvitationV1, 'red', alice.id),
            }),
          )
          .run();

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

        for (const index of [1, 2]) {
          yield* execution.executeCommandOutbox.drain(index);
          expect(yield* invitations).toEqual({ red: [alice], blue: [] });
        }

        // 2 — Enrollment freezes Red's pending invitations while Blue switches.
        const red = yield* openPublisher({
          aggregateId: 'red',
          release: pendingTeamV3,
          offers: [alice, bob, cyd],
        });
        const blue = yield* openPublisher({
          aggregateId: 'blue',
          release: pendingTeamV3,
          offers: [alice, bob, bea],
        });
        expect(yield* blue.queue.deliver(blue.subscriber)).toBe(0);
        yield* execution.executeCommandOutbox.drain();
        const mixed = { red: [alice], blue: [bea, bob] };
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
        expect(yield* red.queue.deliver(red.subscriber)).toBe(0);
        const interrupted = yield* Effect.exit(
          execution.executeCommandOutbox.drain(4),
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

        // The publisher can finish delivery while this release is still behind.
        expect(yield* red.queue.deliver(red.subscriber)).toBe(2);
        expect(yield* invitations).toEqual(mixed);
        for (const index of [4, 5, 6]) {
          yield* execution.executeCommandOutbox.drain(index);
        }
        expect(visible).toEqual([
          { red: [alice], blue: [] },
          { red: [alice], blue: [] },
          mixed,
          { ...mixed, red: [bob, cyd] },
          { ...mixed, red: [cyd] },
          { ...mixed, red: [] },
        ]);
        expect(execution.applied).toMatchObject([
          { sourceIndex: 0, serviceIndex: 1, operations: [] },
          { sourceIndex: 0, serviceIndex: 2, operations: [] },
          { sourceIndex: 0, serviceIndex: 3 },
          {
            sourceIndex: 0,
            serviceIndex: 4,
            operations: [
              { operationName: 'create' },
              { operationName: 'create' },
              { operationName: 'delete' },
            ],
          },
          { sourceIndex: 1, serviceIndex: 5 },
          { sourceIndex: 2, serviceIndex: 6 },
        ]);
        const predecessorRows = yield* makeContractReadDb({
          db: original,
          ...resolveModels(usersV1),
        }).findMany(teamInvitationV1);
        expect(predecessorRows).toHaveLength(4);
        expect(predecessorRows).toEqual(
          expect.arrayContaining([
            { aggregateId: 'red', resource: alice },
            { aggregateId: 'red', resource: bob },
            { aggregateId: 'blue', resource: alice },
            { aggregateId: 'blue', resource: bob },
          ]),
        );
      }).pipe(
        Effect.provide(Layer.effectContext(managedRuntime.contextEffect)),
      ),
  );
});
