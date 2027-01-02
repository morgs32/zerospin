import { assert, describe, expect, it } from '@effect/vitest';
import { makeResourceDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import type { ISelectionInput } from '@zerospin/core/models/selectionInput';
import type { IAnyModels } from '@zerospin/core/models/types';
import type { IAnyServiceRelease } from '@zerospin/core/service/types';
import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { openHarnessDb } from '@zerospin/core/testing/systemHarness/openHarnessDb';
import { makeSystem, makeSystemSpec } from '@zerospin/sdk/server';
import { makeSelectionFanoutQueue } from '@zerospin/system-worker/makeSelectionFanoutQueue/makeSelectionFanoutQueue';
import { eq } from 'drizzle-orm';
import { Deferred, Effect, Exit, Fiber, Layer } from 'effect';
import { identity } from 'effect/Function';
import { afterAll, vi } from 'vitest';

/* oxlint-disable eslint/no-restricted-imports -- Exercise the source and subscriber transactions using the Team Chatroom releases. */
import { materializeCommandTx as materializeServiceCommandTx } from '../../../packages/owner-release-worker/src/ServiceVersionRepo/materializeCommandTx.ts';
import { readEvaluatedCommand } from '../../../packages/owner-release-worker/src/ServiceVersionRepo/readEvaluatedCommand.ts';
import { aggregateVersionRepoDbConfig } from '../../../packages/system-worker/src/AggregateVersionRepo/aggregateVersionRepoDbConfig.ts';
import { materializeCommandTx } from '../../../packages/system-worker/src/AggregateVersionRepo/materializeCommandTx.ts';
import { selectionDbConfig } from '../../../packages/system-worker/src/makeSelectionFanoutQueue/selectionStorage.ts';
import { ServiceChains } from '../../../packages/system-worker/src/repoServices/ServiceChains.ts';
import { ServiceVersionChains } from '../../../packages/system-worker/src/repoServices/ServiceVersionChains.ts';
import { admitAggregateSelectionBatch } from '../../../packages/system-worker/src/ServiceChain/admitAggregateSelection.ts';
import { readServiceCommand } from '../../../packages/system-worker/src/ServiceChain/readServiceCommand.ts';
import { serviceChainDbConfig } from '../../../packages/system-worker/src/ServiceChain/serviceChainDbConfig.ts';
import { serviceVersionRepoDbConfig } from '../../../packages/system-worker/src/ServiceVersionRepo/serviceVersionRepoDbConfig.ts';
import { membershipV1 } from '../src/zerospin/models/membershipV1.ts';
import { teamInvitationV1 } from '../src/zerospin/models/teamInvitationV1.ts';
import { system } from '../src/zerospin/system.ts';
import { teamV2 } from '../src/zerospin/teamV2.ts';
import { usersV1 } from '../src/zerospin/usersV1.ts';

import { admittedAssignments } from './selection/admittedAssignments.ts';
import { dualPublisherTeamV3 } from './selection/dualPublisherTeamV3.ts';
/* oxlint-enable eslint/no-restricted-imports */
import { enrollFixtureSelection } from './selection/enrollFixtureSelection.ts';
import { invitationSearchV1 } from './selection/invitationSearchV1.ts';
import { inviteeSession } from './selection/inviteeSession.ts';
import { openSelectionAlarms } from './selection/openSelectionAlarms.ts';
import { openSelectionStorage } from './selection/openSelectionStorage.ts';
import { profileService } from './selection/profileServiceV1.ts';

vi.mock('cloudflare:workers', () => ({ env: {} }));

const fanoutSystem = makeSystem({
  name: system.name,
  aggregates: {
    ...system.aggregates,
    team: {
      scheduleDispatcher: 2,
      releases: { ...system.aggregates.team.releases, 3: dualPublisherTeamV3 },
    },
  },
  services: {
    users: system.services.users,
    search: { releases: { 1: invitationSearchV1 } },
  },
});
const { managedRuntime } = makeConfig({ system: fanoutSystem });
afterAll(() => managedRuntime.dispose());

const { subscriptions, selections, pendingChanges } = selectionDbConfig.schema;
const source = {
  systemId: 'chatroom',
  aggregateName: 'team',
  aggregateVersion: 2,
  aggregateId: 'acme',
};
const users = {
  ...source,
  serviceName: 'users',
  serviceVersion: 1,
  actorName: 'invitationPublisher',
  actorVersion: 1,
  namespace: 'invitationPublisher',
};
const models: IAnyModels = teamV2.models;
const teamDb = makeResourceDbConfig({
  models,
  otherTables: aggregateVersionRepoDbConfig.tables,
});
const openTeam = openHarnessDb(teamDb);
function openService(release: IAnyServiceRelease) {
  return openSelectionStorage(
    makeResourceDbConfig({
      ...release,
      otherTables: serviceVersionRepoDbConfig.tables,
    }),
  );
}
const offer = {
  id: 'inv_offer',
  requestedByUserId: 'alice',
  targetUserId: 'bob',
  targetEmail: null,
  role: 'member',
  status: 'pending',
  expiresAt: Number.MAX_SAFE_INTEGER,
  respondedByUserId: null,
  createdAt: new Date(0),
  updatedAt: new Date(0),
} as const;

describe('Whole Actor selection delivery', () => {
  // 1. Close an evaluator that never enrolled.
  // 2. Retry the old stop with a successor enrolled.
  it.effect(
    'closes a never-enrolled evaluator without ending a later interval',
    () =>
      Effect.gen(function* () {
        const db = yield* openTeam;
        const { recoveryRegistry } = yield* openSelectionAlarms;
        const seen: {
          serviceVersion: number;
          inputs: readonly ISelectionInput[];
        }[] = [];
        const queue = makeSelectionFanoutQueue({
          db,
          recoveryRegistry,
          admitAggregateSelection: ({ binding, inputs }) => {
            seen.push({ serviceVersion: binding.serviceVersion, inputs });
            return Effect.succeed(admittedAssignments({ binding, inputs }));
          },
        });

        // 1 — No materialization bound or end delivery is necessary.
        const stop = { binding: users, keepStream: false };
        const readSourceIndex = () => {
          throw new Error('No interval requires a materialization stop');
        };
        expect(yield* queue.stop(stop, readSourceIndex)).toBe(true);
        expect(queue.due()).toEqual([]);
        const delayed = yield* Effect.exit(
          enrollFixtureSelection(db, users, teamV2),
        );
        expect(Exit.findErrorOption(delayed)).toMatchObject({
          value: { code: 'owner-release-retired' },
        });

        // 2 — The successor starts normally without an end predecessor.
        const successor = { ...users, serviceVersion: 2 };
        yield* enrollFixtureSelection(db, successor, teamV2, () => 5);
        expect(yield* queue.stop(stop, readSourceIndex)).toBe(true);
        expect(yield* queue.catchup(successor)).toBe(5);
        expect(seen).toEqual([
          {
            serviceVersion: 2,
            inputs: [
              {
                _tag: 'Initial',
                sourceIndex: 5,
                previousEndCommandId: null,
                changes: { upserted: [], deleted: [] },
              },
            ],
          },
        ]);
        expect(queue.due()).toEqual([]);
      }),
  );

  // 1. Enroll Search and advance the Team.
  // 2. Enroll Users ahead of the selected tip.
  // 3. Freeze the Users stop while the Team advances.
  // 4. Reopen storage and finish the Users stop.
  // 5. Deliver the later Search delta.
  it.effect(
    'freezes the stop above its baseline while a different destination receives later changes',
    () =>
      Effect.gen(function* () {
        const store = yield* openSelectionStorage(teamDb);
        const { db } = store;
        const firstRuntime = yield* openSelectionAlarms;
        const search = { ...users, serviceName: 'search' };
        const seen: {
          serviceName: string;
          inputs: readonly ISelectionInput[];
        }[] = [];
        const connect = (
          sourceDb: typeof store.db,
          recoveryRegistry: typeof firstRuntime.recoveryRegistry,
        ) =>
          makeSelectionFanoutQueue({
            db: sourceDb,
            recoveryRegistry,
            admitAggregateSelection: ({ binding, inputs }) => {
              seen.push({ serviceName: binding.serviceName, inputs });
              return Effect.succeed(
                inputs.map(({ _tag, sourceIndex }) => ({
                  binding,
                  id: `cmd_${binding.serviceName}_${_tag}_${sourceIndex}`,
                  destinationIndex: sourceIndex + 1,
                  sourceIndex,
                })),
              );
            },
          });
        const queue = connect(db, firstRuntime.recoveryRegistry);
        for (const userId of ['bob', 'cyd']) {
          db.insert(teamInvitationV1.drizzleSchema)
            .values(
              yield* teamInvitationV1.table.encodeRow({
                ...offer,
                id: `inv_${userId}`,
                targetUserId: userId,
              }),
            )
            .run();
        }
        const { materializationHead } = aggregateVersionRepoDbConfig.schema;
        const readSourceIndex = (
          tx: Parameters<
            NonNullable<Parameters<typeof enrollFixtureSelection>[3]>
          >[0],
        ) => tx.select().from(materializationHead).get()?.aggregateIndex ?? 0;

        // 1 — Search supplies a live destination through later source changes.
        yield* enrollFixtureSelection(db, search, teamV2, readSourceIndex);
        const [searchId] = queue.due();
        yield* queue.deliver(searchId!);
        const stop = { binding: users, keepStream: false };
        for (let aggregateIndex = 1; aggregateIndex <= 10; aggregateIndex++) {
          const invitee =
            aggregateIndex === 3 ? 'bob' : aggregateIndex === 9 ? 'cyd' : null;
          const command =
            invitee === null
              ? {
                  origin: 'direct' as const,
                  commandName: 'addTeamMember',
                  payload: { userId: `unrelated_${aggregateIndex}` },
                }
              : {
                  ...inviteeSession(source.aggregateId, invitee),
                  commandName: 'acceptInvitation',
                  payload: { invitationId: `inv_${invitee}`, userId: invitee },
                };
          const committed = yield* materializeCommandTx(db, {
            key: source,
            aggregateRelease: teamV2,
            mode: 'original',
            commitWithRecovery: identity,
            row: {
              aggregateName: source.aggregateName,
              aggregateId: source.aggregateId,
              aggregateVersion: source.aggregateVersion,
              ...command,
              id: `cmd_${aggregateIndex}`,
              aggregateIndex,
              contractVersion: 1,
              payload: JSON.stringify(command.payload),
              outcome: null,
            },
          });
          expect(committed?.outcome._tag).toBe('Success');

          // 2 — The Users baseline advances beyond the latest selection change.
          if (aggregateIndex === 5) {
            expect(yield* queue.deliver(searchId!)).toBe(3);
            yield* enrollFixtureSelection(db, users, teamV2, readSourceIndex);
            const [usersId] = queue.due();
            expect(yield* queue.deliver(usersId!)).toBe(5);
          }

          // 3 — The change at 9 belongs to Search, beyond the Users stop.
          if (aggregateIndex === 7) {
            expect(yield* queue.stop(stop, readSourceIndex)).toBe(false);
          }
        }
        expect(firstRuntime.wakeAt()).not.toBeNull();

        // 4 — The persisted stop still ends at 7 after the Team reaches 10.
        yield* store.reopen;
        const restarted = connect(
          store.db,
          (yield* openSelectionAlarms).recoveryRegistry,
        );
        expect(yield* restarted.stop(stop, readSourceIndex)).toBe(false);
        const [stillLive, usersId] = restarted.due();
        expect(stillLive).toBe(searchId);
        yield* restarted.deliver(usersId!);
        expect(yield* restarted.stop(stop, readSourceIndex)).toBe(true);
        expect(
          seen
            .filter(({ serviceName }) => serviceName === users.serviceName)
            .flatMap(({ inputs }) => inputs),
        ).toMatchObject([
          { _tag: 'Initial', sourceIndex: 5, previousEndCommandId: null },
          {
            _tag: 'End',
            sourceIndex: 7,
            startCommandId: 'cmd_users_Initial_5',
          },
        ]);
        expect(store.db.select().from(pendingChanges).all()).toMatchObject([
          { sourceIndex: 9 },
        ]);

        // 5 — Only Search was owed the change after 7.
        expect(yield* restarted.deliver(searchId!)).toBe(9);
        expect(seen.at(-1)).toMatchObject({
          serviceName: 'search',
          inputs: [{ _tag: 'Delta', sourceIndex: 9, previousSourceIndex: 3 }],
        });
        expect(store.db.select().from(pendingChanges).all()).toEqual([]);
        expect(restarted.due()).toEqual([]);
      }).pipe(
        Effect.provide(Layer.effectContext(managedRuntime.contextEffect)),
      ),
  );

  it.effect(
    'delivers the dormant Team’s entire selection and acknowledges the initial position at zero',
    () =>
      Effect.gen(function* () {
        const db = yield* openTeam;
        db.insert(teamInvitationV1.drizzleSchema)
          .values(yield* teamInvitationV1.table.encodeRow(offer))
          .run();
        yield* enrollFixtureSelection(db, users, teamV2);
        const received: ISelectionInput[] = [];
        const queue = makeSelectionFanoutQueue({
          db,
          recoveryRegistry: (yield* openSelectionAlarms).recoveryRegistry,
          admitAggregateSelection: ({ binding, inputs }) => {
            expect(binding).toEqual(users);
            received.push(...inputs);
            return Effect.succeed([
              {
                binding,
                id: 'cmd_initial',
                destinationIndex: 1,
                sourceIndex: inputs[0]!.sourceIndex,
              },
            ]);
          },
        });
        const [id] = queue.due();
        expect(id).toBeDefined();
        yield* queue.deliver(id!);
        expect(received).toMatchObject([
          {
            _tag: 'Initial',
            previousEndCommandId: null,
            sourceIndex: 0,
            changes: {
              upserted: [offer],
              deleted: [],
            },
          },
        ]);
        yield* enrollFixtureSelection(db, users, teamV2);
        expect(db.select().from(subscriptions).get()?.acknowledgedIndex).toBe(
          0,
        );
        expect(queue.due()).toEqual([]);
        expect(
          db.select().from(selectionDbConfig.schema.pendingBaselines).all(),
        ).toEqual([]);
      }),
  );
  it.effect(
    'retains separate Team position 12 deltas through independent acknowledgements',
    () =>
      Effect.gen(function* () {
        const team = yield* openSelectionStorage(teamDb);
        for (const userId of ['bob', 'cyd']) {
          team.db
            .insert(teamInvitationV1.drizzleSchema)
            .values(
              yield* teamInvitationV1.table.encodeRow({
                ...offer,
                id: `inv_${userId}`,
                targetUserId: userId,
              }),
            )
            .run();
        }
        const search = { ...users, serviceName: 'search' };
        const usersChain = yield* openSelectionStorage(serviceChainDbConfig);
        const searchChain = yield* openSelectionStorage(serviceChainDbConfig);
        const registered = makeSystemSpec({ system: fanoutSystem });
        const held = yield* Deferred.make<void>();
        const releaseReply = yield* Deferred.make<void>();
        const seen: { serviceName: string; input: ISelectionInput }[] = [];
        let holdSearch = true;
        const registry = (yield* openSelectionAlarms).recoveryRegistry;
        const connect = (recoveryRegistry: typeof registry) =>
          makeSelectionFanoutQueue({
            db: team.db,
            recoveryRegistry,
            admitAggregateSelection: ({ binding, inputs }) =>
              Effect.gen(function* () {
                const isSearch = binding.serviceName === search.serviceName;
                const store = isSearch ? searchChain : usersChain;
                for (const input of inputs) {
                  seen.push({ serviceName: binding.serviceName, input });
                }
                const admitted = yield* admitAggregateSelectionBatch({
                  db: store.db,
                  key: {
                    systemId: source.systemId,
                    serviceName: binding.serviceName,
                  },
                  registered,
                  delivery: { source, binding, inputs },
                  commitWithRecovery: identity,
                });
                if (isSearch && holdSearch && inputs[0]?._tag === 'Delta') {
                  yield* Deferred.succeed(held, undefined);
                  yield* Deferred.await(releaseReply);
                  return yield* Effect.fail('lost Search delta reply');
                }
                return admitted;
              }).pipe(
                Effect.provideService(ServiceVersionChains, {
                  getRepo: () => Effect.die('Unexpected compacted history'),
                }),
              ),
          });
        const { materializationHead } = aggregateVersionRepoDbConfig.schema;
        const readIndex = (
          tx: Parameters<
            NonNullable<Parameters<typeof enrollFixtureSelection>[3]>
          >[0],
        ) => tx.select().from(materializationHead).get()?.aggregateIndex ?? 0;
        yield* enrollFixtureSelection(team.db, users, teamV2, readIndex);
        let queue = connect(registry);
        const [usersId] = queue.due();
        yield* queue.deliver(usersId!);
        for (let aggregateIndex = 1; aggregateIndex <= 12; aggregateIndex++) {
          const invitee =
            aggregateIndex === 5 ? 'bob' : aggregateIndex === 12 ? 'cyd' : null;
          const command =
            invitee === null
              ? {
                  origin: 'direct' as const,
                  commandName: 'addTeamMember',
                  payload: { userId: `unrelated_${aggregateIndex}` },
                }
              : {
                  ...inviteeSession(source.aggregateId, invitee),
                  commandName: 'acceptInvitation',
                  payload: { invitationId: `inv_${invitee}`, userId: invitee },
                };
          const committed = yield* materializeCommandTx(team.db, {
            key: source,
            aggregateRelease: teamV2,
            mode: 'original',
            commitWithRecovery: identity,
            row: {
              aggregateName: source.aggregateName,
              aggregateId: source.aggregateId,
              aggregateVersion: source.aggregateVersion,
              ...command,
              id: `cmd_${aggregateIndex}`,
              aggregateIndex,
              contractVersion: 1,
              payload: JSON.stringify(command.payload),
              outcome: null,
            },
          });
          expect(committed?.outcome._tag).toBe('Success');
          if (aggregateIndex === 5) {
            expect(yield* queue.deliver(usersId!)).toBe(5);
          }
          if (aggregateIndex === 9) {
            expect(
              team.db.select().from(materializationHead).get()?.aggregateIndex,
            ).toBe(9);
            expect(team.db.select().from(selections).all()).toMatchObject([
              { tip: 5 },
            ]);
            yield* enrollFixtureSelection(team.db, search, teamV2, readIndex);
          }
        }
        const state = () =>
          team.db
            .select()
            .from(subscriptions)
            .orderBy(subscriptions.subscriberId)
            .all();
        expect(state()).toMatchObject([
          { acknowledgedIndex: 5 },
          { enrolledAt: 9, acknowledgedIndex: null },
        ]);
        const searchId = state()[1]!.subscriberId;
        const pending = () =>
          team.db
            .select()
            .from(pendingChanges)
            .orderBy(pendingChanges.selectionId)
            .all();
        const captured = pending();
        expect(captured).toMatchObject([
          { sourceIndex: 12, previousSourceIndex: 5 },
          { sourceIndex: 12, previousSourceIndex: 0 },
        ]);
        expect(yield* queue.deliver(searchId)).toBe(9);
        expect(seen.at(-1)).toMatchObject({
          serviceName: 'search',
          input: {
            _tag: 'Initial',
            previousEndCommandId: null,
            sourceIndex: 9,
            changes: {
              upserted: expect.arrayContaining([
                expect.objectContaining({ id: 'inv_bob', status: 'accepted' }),
                expect.objectContaining({ id: 'inv_cyd', status: 'pending' }),
              ]),
            },
          },
        });
        const delivering = yield* queue
          .deliver(searchId)
          .pipe(Effect.forkScoped);
        yield* Deferred.await(held);
        expect(yield* queue.deliver(usersId!)).toBe(12);
        expect(state()).toMatchObject([
          { acknowledgedIndex: 12 },
          { acknowledgedIndex: 9 },
        ]);
        expect(pending()).toEqual(captured.slice(1));
        const [searchDelta, usersDelta] = seen.slice(-2).map(row => row.input);
        expect(usersDelta).toMatchObject({
          sourceIndex: 12,
          previousSourceIndex: 5,
        });
        expect(searchDelta).toEqual({ ...usersDelta, previousSourceIndex: 9 });
        const key = {
          systemId: source.systemId,
          serviceName: search.serviceName,
        };
        const retained = yield* readServiceCommand({
          db: searchChain.db,
          key,
          serviceIndex: 2,
        });
        const usersRetained = yield* readServiceCommand({
          db: usersChain.db,
          key: { ...key, serviceName: users.serviceName },
          serviceIndex: 3,
        });
        expect(retained).toMatchObject({
          serviceIndex: 2,
          publisherName: 'team',
          publisherVersion: 2,
          payload: {
            sourceAggregateId: source.aggregateId,
            previousSourceIndex: 9,
          },
        });
        expect(usersRetained).toMatchObject({
          serviceIndex: 3,
          publisherName: 'team',
          publisherVersion: 2,
          payload: {
            sourceAggregateId: source.aggregateId,
            previousSourceIndex: 5,
          },
        });
        expect(retained?.id).not.toBe(usersRetained?.id);
        yield* Deferred.succeed(releaseReply, undefined);
        expect(
          Exit.findErrorOption(yield* Fiber.await(delivering)),
        ).toMatchObject({ value: 'lost Search delta reply' });
        yield* team.reopen;
        yield* searchChain.reopen;
        expect(pending()).toEqual(captured.slice(1));
        expect(state()).toMatchObject([
          { acknowledgedIndex: 12 },
          { acknowledgedIndex: 9 },
        ]);
        holdSearch = false;
        queue = connect((yield* openSelectionAlarms).recoveryRegistry);
        expect(yield* queue.deliver(searchId)).toBe(12);
        expect(seen.at(-1)?.input).toEqual(searchDelta);
        expect(
          yield* readServiceCommand({
            db: searchChain.db,
            key,
            serviceIndex: 2,
          }),
        ).toEqual(retained);
        expect(
          searchChain.db
            .select()
            .from(serviceChainDbConfig.schema.commands)
            .all(),
        ).toHaveLength(2);
        expect(pending()).toEqual([]);
      }).pipe(
        Effect.provide(Layer.effectContext(managedRuntime.contextEffect)),
      ),
  );

  it.effect(
    'reopens with the original baseline, then delivers an add and a filter exit across an unrelated write',
    () =>
      Effect.gen(function* () {
        const binding = {
          ...users,
          actorName: 'directoryPublisher',
          aggregateVersion: 3,
        };
        const store = yield* openSelectionStorage(teamDb);
        const { db } = store;
        db.insert(teamInvitationV1.drizzleSchema)
          .values(yield* teamInvitationV1.table.encodeRow(offer))
          .run();
        const members = ['alice', 'bob'].map(userId => ({
          id: `mem_${userId}` as const,
          userId,
          createdAt: new Date(0),
          updatedAt: new Date(0),
        }));
        for (const member of members) {
          db.insert(membershipV1.drizzleSchema)
            .values(yield* membershipV1.table.encodeRow(member))
            .run();
        }

        // Enrollment sees both memberships. The invitation only matches while Bob is absent.
        yield* enrollFixtureSelection(db, binding, dualPublisherTeamV3);
        for (const [aggregateIndex, commandName, contractVersion, payload] of [
          [1, 'removeTeamMember', 2, { userId: 'bob' }],
          [2, 'setTeamAdmin', 1, { userId: 'alice', admin: true }],
          [3, 'addTeamMember', 1, { userId: 'bob' }],
        ] as const) {
          const result = yield* materializeCommandTx(db, {
            key: { ...source, aggregateVersion: 3 },
            aggregateRelease: dualPublisherTeamV3,
            mode: 'original',
            commitWithRecovery: identity,
            row: {
              aggregateName: source.aggregateName,
              aggregateId: source.aggregateId,
              aggregateVersion: 3,
              origin: 'direct',
              id: `cmd_${aggregateIndex}`,
              aggregateIndex,
              commandName,
              contractVersion,
              payload: JSON.stringify(payload),
              outcome: null,
            },
          });
          expect(result?.outcome._tag, commandName).toBe('Success');
        }

        const batches: (readonly ISelectionInput[])[] = [];
        for (const attempt of [1, 2]) {
          const queue = makeSelectionFanoutQueue({
            db: store.db,
            recoveryRegistry: (yield* openSelectionAlarms).recoveryRegistry,
            admitAggregateSelection: ({ inputs, binding }) => {
              batches.push(inputs);
              if (attempt === 1) return Effect.fail('lost reply');
              return Effect.succeed(admittedAssignments({ binding, inputs }));
            },
          });
          const [subscriber] = queue.due();
          if (!subscriber) throw new Error('Missing subscriber');
          if (attempt === 1) {
            const lost = yield* Effect.exit(queue.deliver(subscriber));
            expect(Exit.findErrorOption(lost)).toMatchObject({
              value: 'lost reply',
            });
            yield* store.reopen;
            yield* enrollFixtureSelection(
              store.db,
              binding,
              dualPublisherTeamV3,
            );
          } else {
            expect(yield* queue.catchup(binding)).toBe(3);
            expect(queue.due()).toEqual([]);
          }
        }
        expect(
          batches.map(inputs => inputs.map(input => input.sourceIndex)),
        ).toEqual([[0], [0], [1, 3]]);
        const observed = batches.flat();
        expect(observed[1]).toEqual(observed[0]);
        const baseline = observed[0];
        assert(baseline?._tag === 'Initial');
        expect(baseline.changes.upserted).toHaveLength(2);
        expect(observed.slice(1)).toMatchObject([
          {
            _tag: 'Initial',
            previousEndCommandId: null,
            sourceIndex: 0,
            changes: {
              upserted: expect.arrayContaining(
                members.map(member => expect.objectContaining(member)),
              ),
              deleted: [],
            },
          },
          {
            _tag: 'Delta',
            previousSourceIndex: 0,
            sourceIndex: 1,
            changes: {
              upserted: [offer],
              deleted: [{ modelName: 'membership', id: 'mem_bob' }],
            },
          },
          {
            _tag: 'Delta',
            previousSourceIndex: 1,
            sourceIndex: 3,
            changes: {
              upserted: [{ id: 'mem_bob' }],
              deleted: [{ modelName: 'teamInvitation', id: offer.id }],
            },
          },
        ]);
      }).pipe(
        Effect.provide(Layer.effectContext(managedRuntime.contextEffect)),
      ),
  );
  it.effect(
    'recovers lost admission replies at 42 and 43 before either Service applies the updates',
    () =>
      Effect.gen(function* () {
        const db = yield* openTeam;
        db.insert(teamInvitationV1.drizzleSchema)
          .values(yield* teamInvitationV1.table.encodeRow(offer))
          .run();
        const usersChain = yield* openHarnessDb(serviceChainDbConfig);
        const searchChain = yield* openSelectionStorage(serviceChainDbConfig);
        const usersRepo = yield* openService(usersV1);
        const searchRepo = yield* openService(invitationSearchV1);
        const searchRows = () =>
          searchRepo.db.select().from(teamInvitationV1.drizzleSchema).all();
        const registered = makeSystemSpec({ system: fanoutSystem });
        const admitted = yield* Deferred.make<void>();
        const releaseBaselineReply = yield* Deferred.make<void>();
        const searchOffers: ISelectionInput[] = [];
        const usersOffers: ISelectionInput[] = [];
        const queue = makeSelectionFanoutQueue({
          db,
          recoveryRegistry: (yield* openSelectionAlarms).recoveryRegistry,
          admitAggregateSelection: ({ binding, inputs }) =>
            Effect.gen(function* () {
              const isSearch = binding.serviceName === 'search';
              (isSearch ? searchOffers : usersOffers).push(...inputs);
              const assignments = yield* admitAggregateSelectionBatch({
                db: isSearch ? searchChain.db : usersChain,
                key: {
                  systemId: source.systemId,
                  serviceName: binding.serviceName,
                },
                registered,
                delivery: { source, binding, inputs },
                commitWithRecovery: identity,
              });
              if (isSearch && searchOffers.length === 1) {
                yield* Deferred.succeed(admitted, undefined);
                yield* Deferred.await(releaseBaselineReply);
              }
              if (
                isSearch &&
                (searchOffers.length === 1 || searchOffers.length === 3)
              ) {
                return yield* Effect.fail('lost admission reply');
              }
              return assignments;
            }).pipe(
              Effect.provideService(ServiceVersionChains, {
                getRepo: () => Effect.die('Unexpected compacted history'),
              }),
            ),
        });
        const pending = () =>
          db
            .select()
            .from(pendingChanges)
            .orderBy(pendingChanges.sourceIndex)
            .all()
            .map(row => row.sourceIndex);
        const progress = () =>
          db
            .select()
            .from(subscriptions)
            .orderBy(subscriptions.subscriberId)
            .all()
            .map(row => row.acknowledgedIndex);
        yield* enrollFixtureSelection(db, users, teamV2);
        db.update(selections).set({ tip: 41 }).run();
        db.update(subscriptions).set({ enrolledAt: 41 }).run();
        const [usersId] = queue.due();
        yield* queue.deliver(usersId!);
        const { selectionId } = db.select().from(selections).get()!;
        db.update(selections).set({ tip: 42 }).run();
        db.insert(pendingChanges)
          .values(
            yield* selectionDbConfig.tables.pendingChanges.encodeRow({
              selectionId,
              sourceIndex: 42,
              previousSourceIndex: 41,
              changes: {
                upserted: [],
                deleted: [{ modelName: 'teamInvitation', id: 'inv_old' }],
              },
            }),
          )
          .run();
        yield* enrollFixtureSelection(
          db,
          { ...users, serviceName: 'search' },
          teamV2,
        );
        const searchId = db
          .select()
          .from(subscriptions)
          .where(eq(subscriptions.serviceName, 'search'))
          .get()!.subscriberId;
        expect(progress()).toEqual([41, null]);
        expect(pending()).toEqual([42]);

        // Search has durably admitted 42. Commit a new source command before its reply arrives.
        const first = yield* queue.deliver(searchId).pipe(Effect.forkScoped);
        yield* Deferred.await(admitted);
        expect(searchRows()).toEqual([]);
        expect(
          db.select().from(selectionDbConfig.schema.pendingBaselines).all(),
        ).toMatchObject([{ subscriberId: searchId }]);
        db.insert(aggregateVersionRepoDbConfig.schema.materializationHead)
          .values({
            singletonId: 1,
            aggregateIndex: 42,
            dispositionChainHash: 'f'.repeat(64),
          })
          .run();
        const result = yield* materializeCommandTx(db, {
          key: source,
          aggregateRelease: teamV2,
          mode: 'original',
          commitWithRecovery: identity,
          row: {
            aggregateName: source.aggregateName,
            aggregateId: source.aggregateId,
            aggregateVersion: source.aggregateVersion,
            ...inviteeSession(source.aggregateId, 'bob'),
            id: 'cmd_accept',
            aggregateIndex: 43,
            commandName: 'acceptInvitation',
            contractVersion: 1,
            payload: JSON.stringify({
              invitationId: offer.id,
              userId: 'bob',
            }),
            outcome: null,
          },
        });
        expect(result?.outcome._tag).toBe('Success');
        expect(progress()).toEqual([41, null]);
        expect(pending()).toEqual([42, 43, 43]);
        expect(yield* queue.deliver(usersId!)).toBe(43);
        expect(progress()).toEqual([43, null]);
        expect(pending()).toEqual([43]);
        yield* Deferred.succeed(releaseBaselineReply, undefined);
        expect(Exit.findErrorOption(yield* Fiber.await(first))).toMatchObject({
          value: 'lost admission reply',
        });
        yield* searchChain.reopen;
        yield* searchRepo.reopen;
        expect(searchRows()).toEqual([]);
        expect(progress()).toEqual([43, null]);
        expect(pending()).toEqual([43]);
        yield* queue.deliver(searchId);
        expect(progress()).toEqual([43, 42]);
        expect(pending()).toEqual([43]);
        const lost = yield* Effect.exit(queue.deliver(searchId));
        expect(Exit.findErrorOption(lost)).toMatchObject({
          value: 'lost admission reply',
        });
        yield* searchChain.reopen;
        yield* searchRepo.reopen;
        expect(searchRows()).toEqual([]);
        expect(progress()).toEqual([43, 42]);
        expect(pending()).toEqual([43]);
        yield* queue.deliver(searchId);
        expect(progress()).toEqual([43, 43]);
        expect(pending()).toEqual([]);
        expect(queue.due()).toEqual([]);
        expect(searchOffers).toMatchObject([
          {
            _tag: 'Initial',
            previousEndCommandId: null,
            sourceIndex: 42,
            changes: { upserted: [{ status: 'pending' }] },
          },
          {
            _tag: 'Initial',
            previousEndCommandId: null,
            sourceIndex: 42,
            changes: { upserted: [{ status: 'pending' }] },
          },
          { _tag: 'Delta', sourceIndex: 43, previousSourceIndex: 42 },
          { _tag: 'Delta', sourceIndex: 43, previousSourceIndex: 42 },
        ]);
        expect(searchOffers[1]).toEqual(searchOffers[0]);
        expect(searchOffers[2]).toEqual(usersOffers[2]);
        expect(searchOffers[3]).toEqual(searchOffers[2]);
        expect(
          searchChain.db
            .select()
            .from(serviceChainDbConfig.schema.selectionAssignments)
            .all(),
        ).toMatchObject([
          { sourceIndex: 42, destinationIndex: 1 },
          { sourceIndex: 43, destinationIndex: 2 },
        ]);

        // After source cleanup the Chains still supply every input in order.
        for (const [chain, repo, serviceRelease, positions] of [
          [searchChain.db, searchRepo, invitationSearchV1, [42, 43]],
          [usersChain, usersRepo, usersV1, [41, 42, 43]],
        ] as const) {
          const key = {
            systemId: source.systemId,
            serviceName: serviceRelease.name,
            serviceVersion: serviceRelease.version,
          };
          for (const [index, sourceIndex] of positions.entries()) {
            const serviceIndex = index + 1;
            const row = yield* readServiceCommand({
              db: chain,
              key,
              serviceIndex,
            });
            assert(row?.origin === 'subscription');
            const committed = yield* materializeServiceCommandTx(repo.db, {
              key,
              serviceRelease,
              mode: 'replay',
              retainedCommand: null,
              commitWithRecovery: identity,
              row,
            });
            expect(committed).toMatchObject({
              id: row.id,
              serviceIndex,
              sourceIndex,
              outcome: {
                _tag: 'Success',
                success: null,
                finalizedAt: row.admittedAt,
              },
            });
            yield* repo.reopen;
            expect(
              yield* readEvaluatedCommand({
                db: repo.db,
                key,
                command: row,
                serviceIndex,
              }),
            ).toEqual(committed);
            expect(
              repo.db.select().from(teamInvitationV1.drizzleSchema).all(),
            ).toMatchObject([
              { status: sourceIndex === 43 ? 'accepted' : 'pending' },
            ]);
          }
        }
      }).pipe(
        Effect.provideService(ServiceVersionChains, {
          getRepo: () => Effect.die('Unexpected compacted history'),
        }),
        Effect.provideService(ServiceChains, {
          getRepo: () => Effect.die('Unexpected Chain lookup'),
        }),
        Effect.provide(Layer.effectContext(managedRuntime.contextEffect)),
      ),
  );
  it.effect('never substitutes the current Team rows for a lost baseline', () =>
    Effect.gen(function* () {
      const db = yield* openTeam;
      yield* enrollFixtureSelection(db, users, teamV2);
      db.delete(selectionDbConfig.schema.pendingBaselines).run();
      const queue = makeSelectionFanoutQueue({
        db,
        recoveryRegistry: (yield* openSelectionAlarms).recoveryRegistry,
        admitAggregateSelection: () => Effect.die('Unexpected delivery'),
      });
      const [subscriber] = queue.due();
      const lost = yield* Effect.exit(queue.deliver(subscriber!));
      expect(Exit.findErrorOption(lost)).toMatchObject({
        value: { code: 'selection-change-invalid' },
      });
      expect(queue.due()).toEqual([subscriber]);
    }),
  );
  const invalid = 'selection-acknowledgement-invalid';
  const mismatch = 'selection-acknowledgement-mismatch';
  const baseline = {
    binding: users,
    id: 'cmd_initial',
    destinationIndex: 1,
    sourceIndex: 40,
  } as const;
  const first = {
    ...baseline,
    sourceIndex: 42,
    id: 'cmd_a',
    destinationIndex: 2,
  };
  const second = {
    ...baseline,
    sourceIndex: 44,
    id: 'cmd_b',
    destinationIndex: 4,
  };
  for (const [name, acknowledgedIndex, reply, code, concurrentProgress] of [
    [
      'a malformed assignment',
      null,
      [{ ...baseline, destinationIndex: 0 }],
      invalid,
    ],
    ['an empty reply', 40, [], invalid],
    [
      'an unexpected application flag',
      40,
      [first, { ...second, applied: false }],
      invalid,
    ],
    [
      'an assignment for another Service release',
      null,
      [{ ...baseline, binding: { ...users, serviceVersion: 2 } }],
      mismatch,
    ],
    [
      'an initial position before enrollment',
      null,
      [{ ...baseline, sourceIndex: 39 }],
      mismatch,
    ],
    [
      'an initial position beyond the tip',
      null,
      [{ ...baseline, sourceIndex: 45 }],
      mismatch,
    ],
    ['an initial position after enrollment', null, [first], mismatch],
    [
      'a different delta position',
      40,
      [{ ...first, sourceIndex: 41 }],
      mismatch,
    ],
    ['a missing first assignment', 40, [second], mismatch],
    [
      'a prefix shared across Teams',
      40,
      [{ ...first, binding: { ...users, aggregateId: 'beacon' } }, second],
      mismatch,
    ],
    [
      'an unoffered assignment',
      40,
      [first, second, { ...baseline, sourceIndex: 46, destinationIndex: 5 }],
      mismatch,
    ],
    [
      'a repeated command ID',
      40,
      [first, { ...second, id: first.id }],
      mismatch,
    ],
    [
      'a repeated Service position',
      40,
      [first, { ...second, destinationIndex: 2 }],
      mismatch,
    ],
    [
      'a batch whose first Service position reuses committed progress',
      40,
      [{ ...first, destinationIndex: baseline.destinationIndex }, second],
      mismatch,
    ],
    [
      'a batch whose first command ID reuses the admitted start',
      40,
      [{ ...first, id: baseline.id }, second],
      mismatch,
    ],
    [
      'a delta after progress changed in flight',
      40,
      [first, second],
      mismatch,
      42,
    ],
    [
      'an initial after progress changed in flight',
      null,
      [baseline],
      mismatch,
      40,
    ],
  ] as const) {
    // 1. Seed progress and offer a reply under the selected fault.
    // 2. Verify the refusal leaves pending changes intact.
    it.effect(
      `refuses ${name} without advancing or deleting pending changes`,
      () =>
        Effect.gen(function* () {
          // 1 — Some replies race a concurrent cursor change.
          const db = yield* openTeam;
          yield* enrollFixtureSelection(db, users, teamV2);
          db.update(selections).set({ tip: 44 }).run();
          const before = db
            .update(subscriptions)
            .set({
              enrolledAt: 40,
              acknowledgedIndex,
              destinationIndex:
                acknowledgedIndex === null ? 0 : baseline.destinationIndex,
              acknowledgedCommandId:
                acknowledgedIndex === null ? null : baseline.id,
              startCommandId: acknowledgedIndex === null ? null : baseline.id,
            })
            .returning()
            .get()!;
          for (const sourceIndex of [42, 44]) {
            db.insert(pendingChanges)
              .values(
                yield* selectionDbConfig.tables.pendingChanges.encodeRow({
                  selectionId: before.selectionId,
                  sourceIndex,
                  previousSourceIndex: sourceIndex - 2,
                  changes: {
                    upserted: [],
                    deleted: [{ modelName: 'teamInvitation', id: 'inv_old' }],
                  },
                }),
              )
              .run();
          }
          const pending = db.select().from(pendingChanges).all();
          const queue = makeSelectionFanoutQueue({
            db,
            recoveryRegistry: (yield* openSelectionAlarms).recoveryRegistry,
            admitAggregateSelection: () => {
              if (concurrentProgress !== undefined) {
                db.update(subscriptions)
                  .set({ acknowledgedIndex: concurrentProgress })
                  .run();
              }
              return Effect.succeed(reply);
            },
          });

          // 2 — Any concurrent progress already committed survives the refusal.
          const refused = yield* Effect.exit(
            queue.deliver(before.subscriberId),
          );
          expect(Exit.findErrorOption(refused)).toMatchObject({
            value: { code },
          });
          expect(db.select().from(subscriptions).all()).toEqual([
            {
              ...before,
              acknowledgedIndex: concurrentProgress ?? acknowledgedIndex,
            },
          ]);
          expect(db.select().from(pendingChanges).all()).toEqual(pending);
        }),
    );
  }
  // 1. Seed independent predecessor chains.
  // 2. Refuse a reply attributed to the wrong Organization.
  // 3. Advance each destination from its own predecessor.
  // 4. Refuse Acme’s missing predecessor.
  it.effect(
    'isolates the Acme and Beacon queues, accepts a sparse predecessor and refuses a missing one',
    () =>
      Effect.gen(function* () {
        const models: IAnyModels = profileService.models;
        const db = yield* openHarnessDb(
          makeResourceDbConfig({
            models,
            otherTables: selectionDbConfig.tables,
          }),
        );
        const binding = {
          ...users,
          aggregateName: 'organization',
          aggregateVersion: 1,
          actorName: 'memberProfilePublisher',
          namespace: 'memberProfilePublisher',
        };
        const observed: { aggregateId: string; input: ISelectionInput }[] = [];
        const offers: number[][] = [];
        let forge = true;
        const queue = makeSelectionFanoutQueue({
          db,
          recoveryRegistry: (yield* openSelectionAlarms).recoveryRegistry,
          admitServiceSelection: ({ inputs, binding }) => {
            offers.push(inputs.map(input => input.sourceIndex));
            observed.push(
              ...inputs.map(input => ({
                aggregateId: binding.aggregateId,
                input,
              })),
            );
            return Effect.succeed(
              inputs.slice(0, 1).map(input => ({
                binding: forge
                  ? { ...binding, aggregateId: 'beacon' }
                  : binding,
                id: 'cmd_profile_' + input.sourceIndex,
                destinationIndex: input.sourceIndex + 1,
                sourceIndex: input.sourceIndex,
              })),
            );
          },
        });

        // 1 — Beacon’s baseline may be ahead of its shared predecessor.
        for (const [aggregateId, tip, previousSourceIndex] of [
          ['acme', 42, 40],
          ['beacon', 41, 0],
        ] as const) {
          yield* enrollFixtureSelection(
            db,
            { ...binding, aggregateId },
            profileService,
            () => (aggregateId === 'beacon' ? 9 : 0),
          );
          const { selectionId } = db
            .update(selections)
            .set({ tip })
            .where(eq(selections.aggregateId, aggregateId))
            .returning()
            .get()!;
          db.insert(pendingChanges)
            .values(
              yield* selectionDbConfig.tables.pendingChanges.encodeRow({
                selectionId,
                sourceIndex: tip,
                previousSourceIndex,
                changes: {
                  upserted: [],
                  deleted: [{ modelName: 'profile', id: 'pro_old' }],
                },
              }),
            )
            .run();
        }
        const acmeSelection = db
          .update(selections)
          .set({ tip: 44 })
          .where(eq(selections.aggregateId, 'acme'))
          .returning()
          .get()!;
        db.insert(pendingChanges)
          .values(
            yield* selectionDbConfig.tables.pendingChanges.encodeRow({
              selectionId: acmeSelection.selectionId,
              sourceIndex: 44,
              previousSourceIndex: 42,
              changes: {
                upserted: [],
                deleted: [{ modelName: 'profile', id: 'pro_next' }],
              },
            }),
          )
          .run();
        const acme = db
          .update(subscriptions)
          .set({ acknowledgedIndex: 40 })
          .where(eq(subscriptions.aggregateId, 'acme'))
          .returning()
          .get()!;
        const [acmeId, beaconId] = queue.due();
        expect(acmeId).toBe(acme.subscriberId);
        const allPending = db.select().from(pendingChanges).all();
        const before = db.select().from(subscriptions).all();

        // 2 — Neither destination’s progress or payload changes.
        const forged = yield* Effect.exit(queue.deliver(acme.subscriberId));
        expect(Exit.findErrorOption(forged)).toMatchObject({
          value: { code: 'selection-acknowledgement-mismatch' },
        });
        expect(db.select().from(pendingChanges).all()).toEqual(allPending);
        expect(db.select().from(subscriptions).all()).toEqual(before);

        // 3 — Beacon’s delivery cannot release payload still needed by Acme.
        forge = false;
        yield* queue.deliver(beaconId!);
        yield* queue.deliver(beaconId!);
        expect(db.select().from(pendingChanges).all()).toMatchObject([
          { sourceIndex: 42 },
          { sourceIndex: 44 },
        ]);
        expect(queue.due()).toEqual([acme.subscriberId]);
        yield* queue.deliver(acme.subscriberId);
        expect(db.select().from(pendingChanges).all()).toMatchObject([
          { sourceIndex: 44 },
        ]);
        yield* queue.deliver(acme.subscriberId);
        expect(db.select().from(pendingChanges).all()).toEqual([]);
        expect(offers).toEqual([[42, 44], [9], [41], [42, 44], [44]]);
        expect(queue.due()).toEqual([]);
        expect(
          db
            .select()
            .from(subscriptions)
            .orderBy(subscriptions.aggregateId)
            .all(),
        ).toMatchObject([
          { aggregateId: 'acme', acknowledgedIndex: 44 },
          { aggregateId: 'beacon', acknowledgedIndex: 41 },
        ]);

        // 4 — Position 45 is missing, so 46 cannot be offered. Beacon remains idle at 41.
        db.update(selections)
          .set({ tip: 46 })
          .where(eq(selections.selectionId, acme.selectionId))
          .run();
        db.insert(pendingChanges)
          .values(
            yield* selectionDbConfig.tables.pendingChanges.encodeRow({
              selectionId: acme.selectionId,
              sourceIndex: 46,
              previousSourceIndex: 45,
              changes: {
                upserted: [],
                deleted: [{ modelName: 'profile', id: 'pro_new' }],
              },
            }),
          )
          .run();
        expect(queue.due()).toEqual([acme.subscriberId]);
        const missing = yield* Effect.exit(queue.deliver(acme.subscriberId));
        expect(Exit.findErrorOption(missing)).toMatchObject({
          value: { code: 'selection-predecessor-mismatch' },
        });
        const beacon = observed.filter(
          ({ aggregateId }) => aggregateId === 'beacon',
        );
        expect(beacon.map(({ input }) => input)).toMatchObject([
          { _tag: 'Initial', sourceIndex: 9, changes: { upserted: [] } },
          { _tag: 'Delta', previousSourceIndex: 9, sourceIndex: 41 },
        ]);
        expect(
          db
            .select()
            .from(subscriptions)
            .where(eq(subscriptions.aggregateId, 'acme'))
            .get()?.acknowledgedIndex,
        ).toBe(44);
        expect(db.select().from(pendingChanges).all()).toMatchObject([
          { sourceIndex: 46 },
        ]);
      }),
  );
});
