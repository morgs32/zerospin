import { assert, describe, expect, it } from '@effect/vitest';
import type { IEvaluatedServiceCommand } from '@zerospin/core/contracts/evaluatedServiceCommand';
import { makeContractReadDb } from '@zerospin/core/contracts/make/makeContractReadDb';
import { makeResourceDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { readEnrolledSelection } from '@zerospin/core/models/reads/readActorSelection';
import { resolveModels } from '@zerospin/core/models/selectionModels';
import type {
  IAnyModels,
  IEncodedResourceShape,
} from '@zerospin/core/models/types';
import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { getAggregateSelectionSubscriptions } from '@zerospin/core/system/selectionSubscriptions';
import { openHarnessDb } from '@zerospin/core/testing/systemHarness/openHarnessDb';
import { makeSystem, makeSystemSpec } from '@zerospin/sdk/server';
import { makeSelectionFanoutQueue } from '@zerospin/system-worker/makeSelectionFanoutQueue/makeSelectionFanoutQueue';
import { sql } from 'drizzle-orm';
import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Fiber from 'effect/Fiber';
import { identity } from 'effect/Function';
import * as Layer from 'effect/Layer';
import * as Semaphore from 'effect/Semaphore';
import { afterAll, vi } from 'vitest';

/* oxlint-disable eslint/no-restricted-imports -- Exercise the Team and Search releases with their production replay transactions. */
import { readEvaluatedCommand } from '../../../packages/owner-release-worker/src/ServiceVersionRepo/readEvaluatedCommand.ts';
import { replayCommands } from '../../../packages/owner-release-worker/src/ServiceVersionRepo/replayCommands/replayCommands.ts';
import { aggregateVersionRepoDbConfig } from '../../../packages/system-worker/src/AggregateVersionRepo/aggregateVersionRepoDbConfig.ts';
import { materializeCommandTx } from '../../../packages/system-worker/src/AggregateVersionRepo/materializeCommandTx.ts';
import { selectionDbConfig } from '../../../packages/system-worker/src/makeSelectionFanoutQueue/selectionStorage.ts';
import { ServiceChains } from '../../../packages/system-worker/src/repoServices/ServiceChains.ts';
import { ServiceVersionChains } from '../../../packages/system-worker/src/repoServices/ServiceVersionChains.ts';
import { importBranchPage } from '../../../packages/system-worker/src/resourceBranch/importBranchPage.ts';
import {
  admitAggregateSelection,
  admitAggregateSelectionBatch,
} from '../../../packages/system-worker/src/ServiceChain/admitAggregateSelection.ts';
import { readReplayCommandsPage } from '../../../packages/system-worker/src/ServiceChain/readReplayCommandsPage.ts';
import { serviceChainDbConfig } from '../../../packages/system-worker/src/ServiceChain/serviceChainDbConfig.ts';
import type { IServiceCommandOccurrence } from '../../../packages/system-worker/src/ServiceChain/types.ts';
import { serviceVersionRepoDbConfig } from '../../../packages/system-worker/src/ServiceVersionRepo/serviceVersionRepoDbConfig.ts';
import { membershipV1 } from '../src/zerospin/models/membershipV1.ts';
import { teamInvitationV1 } from '../src/zerospin/models/teamInvitationV1.ts';
import { system } from '../src/zerospin/system.ts';
import { teamV2 } from '../src/zerospin/teamV2.ts';
import { usersV1 } from '../src/zerospin/usersV1.ts';

import { admittedAssignments } from './selection/admittedAssignments.ts';
import { directorySearchV1 } from './selection/directorySearchV1.ts';
import { directorySearchV2 } from './selection/directorySearchV2.ts';
import { directoryTeamV2 } from './selection/directoryTeamV2.ts';
import { directoryTeamV3 } from './selection/directoryTeamV3.ts';
import { dualPublisherTeamV3 } from './selection/dualPublisherTeamV3.ts';
/* oxlint-enable eslint/no-restricted-imports */
import { enrollFixtureSelection } from './selection/enrollFixtureSelection.ts';
import { invitationUsersV3 } from './selection/invitationUsersV3.ts';
import { invitationUsersV4 } from './selection/invitationUsersV4.ts';
import { inviteeSession } from './selection/inviteeSession.ts';
import { openSelectionAlarms } from './selection/openSelectionAlarms.ts';
import { openSelectionStorage } from './selection/openSelectionStorage.ts';
import { usersV2 } from './selection/usersV2.ts';

vi.mock('cloudflare:workers', () => ({ env: {} }));

const { managedRuntime } = makeConfig({ system });
afterAll(() => managedRuntime.dispose());
const models: IAnyModels = teamV2.models;
const { selections, pendingChanges } = selectionDbConfig.schema;
const invitations = {
  systemId: system.name,
  aggregateName: 'team',
  aggregateVersion: 2,
  aggregateId: 'red',
  serviceName: 'users',
  serviceVersion: 1,
  actorName: 'invitationPublisher',
  actorVersion: 1,
  namespace: 'invitationPublisher',
};
const openEmpty = openHarnessDb(
  makeResourceDbConfig({
    models,
    otherTables: aggregateVersionRepoDbConfig.tables,
  }),
);
const offer = {
  id: 'inv_offer',
  requestedByUserId: 'alice',
  targetUserId: 'bob',
  targetEmail: null,
  role: 'member',
  status: 'pending',
  expiresAt: 100,
  respondedByUserId: null,
  createdAt: new Date(0),
  updatedAt: new Date(0),
} as const;
const openTeam = Effect.gen(function* () {
  const db = yield* openEmpty;
  db.insert(teamInvitationV1.drizzleSchema)
    .values(yield* teamInvitationV1.table.encodeRow(offer))
    .run();
  return db;
});

const openInheritedSubscription = Effect.gen(function* () {
  const registered = makeSystemSpec({
    system: makeSystem({
      ...system,
      services: {
        users: {
          releases: {
            1: usersV1,
            2: usersV2,
            3: invitationUsersV3,
            4: invitationUsersV4,
          },
        },
      },
    }),
  });
  const db = yield* openHarnessDb(serviceChainDbConfig);
  const { commands, selectionAssignments } = serviceChainDbConfig.schema;
  const { systemId, aggregateName, aggregateVersion, aggregateId } =
    invitations;
  const source = {
    systemId,
    aggregateName,
    aggregateVersion,
    aggregateId,
  };
  const props = {
    db,
    key: { systemId, serviceName: 'users' },
    registered,
    commitWithRecovery: identity,
  };
  const input = {
    _tag: 'Initial',
    previousEndCommandId: null,
    sourceIndex: 0,
    changes: { upserted: [], deleted: [] },
  } as const;
  const inherited = { ...invitations, serviceVersion: 2 };
  return {
    db,
    props,
    source,
    input,
    inherited,
    commands,
    selectionAssignments,
  };
});

describe('Invitation selection during replay', () => {
  it.effect(
    'refuses an undeclared Actor without appending a command or assignment',
    () =>
      Effect.gen(function* () {
        const {
          db,
          props,
          source,
          input,
          inherited,
          commands,
          selectionAssignments,
        } = yield* openInheritedSubscription;
        const refusal = yield* Effect.exit(
          admitAggregateSelection({
            ...props,
            delivery: {
              source,
              binding: { ...inherited, actorVersion: 7 },
              input,
            },
          }),
        );
        expect(Exit.findErrorOption(refusal)).toMatchObject({
          value: { code: 'selection-binding-mismatch' },
        });
        expect(db.select().from(commands).all()).toEqual([]);
        expect(db.select().from(selectionAssignments).all()).toEqual([]);
      }).pipe(
        Effect.provideService(ServiceVersionChains, {
          getRepo: () => Effect.die('Unexpected history read'),
        }),
      ),
  );

  // 1. Admit the original start.
  // 2. Compare exact and conflicting retries concurrently.
  it.effect(
    'recovers the exact original start and refuses mismatched retry bindings',
    () =>
      Effect.gen(function* () {
        const {
          db,
          props,
          source,
          input,
          inherited,
          commands,
          selectionAssignments,
        } = yield* openInheritedSubscription;

        // 1 — Record the assignment for the exact evaluator binding.
        const original = yield* admitAggregateSelection({
          ...props,
          delivery: { source, binding: invitations, input },
        });

        // 2 — Only the exact retry recovers the existing assignment.
        const [retry, wrongBinding, conflict] = yield* Effect.all(
          [
            admitAggregateSelection({
              ...props,
              delivery: { source, binding: invitations, input },
            }),
            Effect.exit(
              admitAggregateSelection({
                ...props,
                delivery: { source, binding: inherited, input },
              }),
            ),
            Effect.exit(
              admitAggregateSelection({
                ...props,
                delivery: {
                  source,
                  binding: invitations,
                  input: { ...input, sourceIndex: 1 },
                },
              }),
            ),
          ],
          { concurrency: 2 },
        );
        expect(retry).toEqual(original);
        expect(Exit.findErrorOption(wrongBinding)).toMatchObject({
          value: { code: 'selection-binding-mismatch' },
        });
        expect(original).toMatchObject({
          binding: invitations,
          sourceIndex: 0,
          destinationIndex: 1,
        });
        expect(Exit.findErrorOption(conflict)).toMatchObject({
          value: { code: 'selection-initial-conflict' },
        });
        expect(db.select().from(commands).all()).toHaveLength(1);
        expect(db.select().from(selectionAssignments).all()).toMatchObject([
          {
            ...invitations,
            id: original.id,
            sourceIndex: 0,
            destinationIndex: 1,
          },
        ]);
      }).pipe(
        Effect.provideService(ServiceVersionChains, {
          getRepo: () => Effect.die('Unexpected history read'),
        }),
      ),
  );
  // 1. Enroll the first interval and hold the committed start reply.
  // 2. Retire the first evaluator and recover start progress.
  // 3. Stop the interval and hold the committed end reply.
  // 4. Open a same-position successor and release the stale replies.
  // 5. End the successor and reopen the publisher before enrolling again.
  it.effect(
    'recovers start and end replies at source 5 before a fresh interval at the same position',
    () =>
      Effect.gen(function* () {
        const { props, source, inherited, db, commands, selectionAssignments } =
          yield* openInheritedSubscription;
        const store = yield* openSelectionStorage(
          makeResourceDbConfig({
            models,
            otherTables: aggregateVersionRepoDbConfig.tables,
          }),
        );
        const successor = { ...invitations, serviceVersion: 3 };
        const readIndex = () => 5;
        const started = yield* Deferred.make<void>();
        const ended = yield* Deferred.make<void>();
        const lateReply = yield* Deferred.make<void>();
        const firstRuntime = yield* openSelectionAlarms;
        const firstQueue = makeSelectionFanoutQueue({
          db: store.db,
          recoveryRegistry: firstRuntime.recoveryRegistry,
          admitAggregateSelection: ({ binding, inputs }) =>
            Effect.gen(function* () {
              const assigned = yield* admitAggregateSelectionBatch({
                ...props,
                delivery: { source, binding, inputs },
              });
              if (inputs[0]?._tag === 'Initial') {
                yield* Deferred.succeed(started, undefined);
              } else {
                yield* Deferred.succeed(ended, undefined);
              }
              yield* Deferred.await(lateReply);
              return assigned;
            }).pipe(
              Effect.provideService(ServiceVersionChains, {
                getRepo: () => Effect.die('Unexpected history read'),
              }),
            ),
        });

        // 1 — The old readiness waiter has no publisher acknowledgement yet.
        yield* enrollFixtureSelection(store.db, invitations, teamV2, readIndex);
        yield* enrollFixtureSelection(store.db, inherited, teamV2, readIndex);
        const [original] = firstQueue.due();
        const staleStart = yield* Effect.forkChild(
          firstQueue.catchup(invitations, undefined, {
            subscriberId: original!,
            selectedThrough: 5,
          }),
        );
        yield* Deferred.await(started);
        const [start] = db.select().from(selectionAssignments).all();
        expect(start).toMatchObject({
          serviceVersion: 1,
          sourceIndex: 5,
          destinationIndex: 1,
        });

        // 2 — The sibling keeps the original stream and the retired binding cannot re-enroll.
        expect(
          yield* firstQueue.stop(
            { binding: invitations, keepStream: true },
            readIndex,
          ),
        ).toBe(true);
        const staleEnrolment = yield* Effect.exit(
          enrollFixtureSelection(store.db, invitations, teamV2, readIndex),
        );
        expect(Exit.findErrorOption(staleEnrolment)).toMatchObject({
          value: { code: 'owner-release-retired' },
        });
        const reopened = yield* openSelectionAlarms;
        const connect = (recoveryRegistry: typeof reopened.recoveryRegistry) =>
          makeSelectionFanoutQueue({
            db: store.db,
            recoveryRegistry,
            admitAggregateSelection: ({ binding, inputs }) =>
              admitAggregateSelectionBatch({
                ...props,
                delivery: { source, binding, inputs },
              }).pipe(
                Effect.provideService(ServiceVersionChains, {
                  getRepo: () => Effect.die('Unexpected history read'),
                }),
              ),
          });
        const queue = connect(reopened.recoveryRegistry);
        yield* reopened.alarms.run();
        yield* reopened.settled;
        expect(queue.due()).toEqual([]);
        expect(db.select().from(commands).all()).toHaveLength(1);

        // 3 — The successor must wait until the publisher acknowledges the end.
        const stop = { binding: inherited, keepStream: false };
        expect(yield* firstQueue.stop(stop, readIndex)).toBe(false);
        const pending = yield* Effect.exit(
          enrollFixtureSelection(store.db, successor, teamV2, readIndex),
        );
        expect(Exit.findErrorOption(pending)).toMatchObject({
          value: { code: 'selection-enrollment-stop-pending' },
        });
        const staleEnd = yield* Effect.forkChild(firstQueue.deliver(original!));
        yield* Deferred.await(ended);
        const [, end] = db.select().from(selectionAssignments).all();
        expect(end).toMatchObject({
          serviceVersion: 1,
          sourceIndex: 5,
          destinationIndex: 2,
        });
        expect(end?.id).not.toBe(start?.id);
        expect(yield* queue.stop(stop, readIndex)).toBe(false);
        yield* reopened.alarms.run();
        yield* reopened.settled;
        expect(yield* queue.stop(stop, readIndex)).toBe(true);
        expect(db.select().from(commands).all()).toHaveLength(2);

        // 4 — The acknowledged End permits a fresh start at the same source position.
        yield* enrollFixtureSelection(store.db, successor, teamV2, readIndex);
        const [next] = queue.due();
        expect(next).not.toBe(original);
        const { subscriptions } = selectionDbConfig.schema;
        expect(store.db.select().from(subscriptions).all()).toMatchObject([
          { subscriberId: next, previousEndCommandId: end?.id },
        ]);
        const staleCatchup = yield* Effect.exit(
          queue.catchup(invitations, undefined, {
            subscriberId: original!,
            selectedThrough: 5,
          }),
        );
        expect(Exit.findErrorOption(staleCatchup)).toMatchObject({
          value: { code: 'selection-binding-mismatch' },
        });
        yield* queue.deliver(next!);
        const [, , fresh] = db.select().from(selectionAssignments).all();
        expect(fresh).toMatchObject({
          serviceVersion: 3,
          sourceIndex: 5,
          destinationIndex: 3,
        });
        expect(fresh?.id).not.toBe(end?.id);
        expect(staleStart.pollUnsafe()).toBeUndefined();
        yield* Deferred.succeed(lateReply, undefined);
        for (const stale of [staleStart, staleEnd]) {
          expect(Exit.findErrorOption(yield* Fiber.await(stale))).toMatchObject(
            {
              value: { code: 'selection-acknowledgement-mismatch' },
            },
          );
        }
        expect(yield* queue.stop(stop, readIndex)).toBe(true);
        expect(yield* queue.catchup(successor)).toBe(5);
        expect(db.select().from(commands).all()).toMatchObject([
          { id: start?.id, commandName: 'startSubscription' },
          { id: end?.id, commandName: 'endSubscription' },
          { id: fresh?.id, commandName: 'startSubscription' },
        ]);

        // 5 — A second replacement keeps the latest end and both original stop acknowledgements.
        const secondStop = { binding: successor, keepStream: false };
        expect(yield* queue.stop(secondStop, readIndex)).toBe(false);
        yield* queue.deliver(next!);
        const secondEnd = db.select().from(selectionAssignments).all().at(-1);
        expect(secondEnd).toMatchObject({
          sourceIndex: 5,
          destinationIndex: 4,
        });

        yield* store.reopen;
        const restarted = connect(
          (yield* openSelectionAlarms).recoveryRegistry,
        );
        const latest = { ...successor, serviceVersion: 4 };
        yield* enrollFixtureSelection(store.db, latest, teamV2, readIndex);
        const [latestId] = restarted.due();
        expect(latestId).toBeGreaterThan(next!);
        expect(store.db.select().from(subscriptions).all()).toMatchObject([
          { subscriberId: latestId, previousEndCommandId: secondEnd?.id },
        ]);
        expect(yield* restarted.stop(stop, readIndex)).toBe(true);
        expect(yield* restarted.stop(secondStop, readIndex)).toBe(true);
        expect(restarted.due()).toEqual([latestId]);
        expect(yield* restarted.catchup(latest)).toBe(5);
        expect(db.select().from(selectionAssignments).all()).toHaveLength(5);
      }),
  );

  it.effect('captures the inherited branch rows in the pending baseline', () =>
    Effect.gen(function* () {
      const db = yield* openEmpty;
      const checkpoint = {
        caughtUpThrough: 7,
        dispositionChainHash: 'a'.repeat(64),
      };
      importBranchPage(
        db,
        models,
        null,
        {
          rows: [
            {
              lastIndex: 3,
              modelName: 'teamInvitation',
              resourceId: offer.id,
              deleted: false,
              resource: JSON.stringify({
                ...offer,
                modelName: 'teamInvitation',
                version: 1,
              }),
            },
          ],
          checkpoint,
        },
        aggregateVersionRepoDbConfig.schema.materializationHead.aggregateIndex,
      );
      yield* enrollFixtureSelection(db, invitations, teamV2);
      const pending = db
        .select()
        .from(selectionDbConfig.schema.pendingBaselines)
        .get();
      assert.isDefined(pending);
      const selection = db.select().from(selections).get();
      assert.isDefined(selection);
      const { resources } =
        yield* selectionDbConfig.tables.pendingBaselines.decodeRow(pending);
      expect(resources).toEqual(
        yield* readEnrolledSelection({ db, release: teamV2, selection }),
      );
      expect(resources).toMatchObject([{ id: offer.id, status: 'pending' }]);
      expect(db.select().from(pendingChanges).all()).toEqual([]);
    }),
  );
  it.effect(
    'retains replay deltas from the first failed application and never resends a restored evaluation',
    () =>
      Effect.gen(function* () {
        const db = yield* openTeam;
        const binding = {
          ...invitations,
          aggregateVersion: 3,
          actorName: 'directoryPublisher',
          namespace: 'directoryPublisher',
        };
        yield* enrollFixtureSelection(db, binding, dualPublisherTeamV3);
        const search = { ...binding, serviceName: 'search' };
        yield* enrollFixtureSelection(db, search, dualPublisherTeamV3);
        const team = {
          aggregateName: 'team',
          aggregateVersion: 2,
          aggregateId: 'red',
        };
        const replay = {
          key: { ...team, aggregateVersion: 3, systemId: system.name },
          aggregateRelease: dualPublisherTeamV3,
          commitWithRecovery: identity,
          mode: 'replay',
          retainedCommand: null,
        } as const;
        const accept = {
          ...replay,
          row: {
            ...team,
            ...inviteeSession(team.aggregateId, 'bob'),
            contractVersion: 1,
            id: 'cmd_accept',
            aggregateIndex: 1,
            commandName: 'acceptInvitation',
            payload: JSON.stringify({
              invitationId: 'inv_offer',
              userId: 'bob',
            }),
            outcome: {
              _tag: 'Success',
              success: null,
              finalizedAt: new Date(1),
            },
          },
        } as const;
        db.run(sql`CREATE TRIGGER abort_replay BEFORE INSERT ON aggregateVersionChainOutbox
          BEGIN SELECT RAISE(ABORT, 'abort replay'); END`);
        const aborted = yield* Effect.exit(materializeCommandTx(db, accept));
        expect(aborted).toMatchObject({
          _tag: 'Failure',
          cause: {
            reasons: [
              {
                defect: {
                  cause: { message: expect.stringContaining('abort replay') },
                },
              },
            ],
          },
        });
        expect(
          db.select().from(teamInvitationV1.drizzleSchema).get(),
        ).toMatchObject({ status: 'pending' });
        expect(db.select().from(membershipV1.drizzleSchema).all()).toEqual([]);
        expect(
          db
            .select()
            .from(aggregateVersionRepoDbConfig.schema.materializationHead)
            .all(),
        ).toEqual([]);
        expect(db.select().from(selections).all()).toMatchObject([
          { serviceName: binding.serviceName, tip: 0 },
          { serviceName: search.serviceName, tip: 0 },
        ]);
        expect(db.select().from(pendingChanges).all()).toEqual([]);
        db.run(sql`DROP TRIGGER abort_replay`);

        const first = yield* materializeCommandTx(db, accept);
        assert.isDefined(first);
        expect(first.outcome).toEqual(accept.row.outcome);
        const original = db.select().from(pendingChanges).all();
        expect(original).toHaveLength(2);
        expect(original[0]?.selectionId).not.toBe(original[1]?.selectionId);
        expect(original[0]?.changes).toEqual(original[1]?.changes);
        expect(
          yield* selectionDbConfig.tables.pendingChanges.decodeRow(
            original[0]!,
          ),
        ).toMatchObject({
          sourceIndex: 1,
          previousSourceIndex: 0,
          changes: {
            upserted: [{ modelName: 'membership', id: 'mem_bob' }],
            deleted: [{ modelName: 'teamInvitation', id: 'inv_offer' }],
          },
        });
        const remove = {
          ...replay,
          row: {
            ...team,
            origin: 'direct',
            id: 'cmd_remove',
            aggregateIndex: 2,
            commandName: 'removeTeamMember',
            contractVersion: 2,
            payload: JSON.stringify({ userId: 'bob' }),
            outcome: {
              _tag: 'Success',
              success: null,
              finalizedAt: new Date(2),
            },
          },
        } as const;
        const last = yield* materializeCommandTx(db, remove);
        assert.isDefined(last);
        const pending = db
          .select()
          .from(pendingChanges)
          .orderBy(pendingChanges.sourceIndex, pendingChanges.selectionId)
          .all();
        expect(pending).toHaveLength(4);
        expect(pending.slice(0, 2)).toEqual(original);
        expect(pending[2]?.selectionId).not.toBe(pending[3]?.selectionId);
        expect(pending[2]?.changes).toEqual(pending[3]?.changes);
        // Removing only the membership brings the unchanged invitation back.
        expect(
          yield* selectionDbConfig.tables.pendingChanges.decodeRow(pending[2]!),
        ).toMatchObject({
          sourceIndex: 2,
          previousSourceIndex: 1,
          changes: {
            upserted: [
              {
                modelName: 'teamInvitation',
                id: 'inv_offer',
                status: 'accepted',
              },
            ],
            deleted: [{ modelName: 'membership', id: 'mem_bob' }],
          },
        });

        // Users reaches 2. A full Search Chain still needs both deltas.
        const offered: number[][] = [];
        const queue = makeSelectionFanoutQueue({
          db,
          recoveryRegistry: (yield* openSelectionAlarms).recoveryRegistry,
          admitAggregateSelection: ({ binding, inputs }) => {
            if (binding.serviceName === 'search') {
              offered.push(inputs.map(input => input.sourceIndex));
              if (inputs[0]!.sourceIndex === 1) {
                return Effect.fail({ code: 'service-admission-backlog-full' });
              }
            }
            return Effect.succeed(admittedAssignments({ binding, inputs }));
          },
        });
        const failed = yield* Effect.exit(queue.catchup(search));
        expect(Exit.findErrorOption(failed)).toMatchObject({
          value: { code: 'service-admission-backlog-full' },
        });
        expect(yield* queue.catchup(binding)).toBe(2);
        const [subscriber] = queue.due();
        assert.isDefined(subscriber);
        const retry = yield* Effect.exit(queue.deliver(subscriber));
        expect(Exit.findErrorOption(retry)).toMatchObject({
          value: { code: 'service-admission-backlog-full' },
        });
        expect(offered).toEqual([[0], [1, 2], [1, 2]]);
        expect(
          db
            .select()
            .from(pendingChanges)
            .orderBy(pendingChanges.sourceIndex, pendingChanges.selectionId)
            .all(),
        ).toEqual(
          pending.filter(row => row.selectionId === original[1]!.selectionId),
        );

        const restored = yield* openTeam;
        yield* enrollFixtureSelection(restored, binding, dualPublisherTeamV3);
        const tips = restored.select().from(selections).all();
        for (const [row, retainedCommand] of [
          [accept.row, first],
          [remove.row, last],
        ] as const) {
          yield* materializeCommandTx(restored, {
            ...replay,
            row,
            retainedCommand,
          });
        }
        expect(
          restored.select().from(teamInvitationV1.drizzleSchema).get(),
        ).toMatchObject({ status: 'accepted' });
        expect(restored.select().from(selections).all()).toEqual(tips);
        expect(restored.select().from(pendingChanges).all()).toEqual([]);
      }).pipe(
        Effect.provide(Layer.effectContext(managedRuntime.contextEffect)),
      ),
  );
});

describe('Search directory replay after repinning Team', () => {
  const system = makeSystem({
    name: 'chatroom',
    aggregates: {
      team: { releases: { 2: directoryTeamV2, 3: directoryTeamV3 } },
    },
    services: {
      search: { releases: { 1: directorySearchV1, 2: directorySearchV2 } },
    },
  });
  const registered = makeSystemSpec({ system });
  const { managedRuntime } = makeConfig({ system });
  afterAll(() => managedRuntime.dispose());
  const ownedModels: IAnyModels = directorySearchV1.models;
  const openSearch = openHarnessDb(
    makeResourceDbConfig({
      models: ownedModels,
      subscriptions: directorySearchV1.subscriptions,
      otherTables: serviceVersionRepoDbConfig.tables,
    }),
  );
  const readOffers = (db: Effect.Success<typeof openSearch>) =>
    makeContractReadDb({ db, ...resolveModels(directorySearchV1) }).findMany(
      teamInvitationV1,
      { orderBy: { id: 'asc' } },
    );

  // 1. Admit sparse updates and replay both pins.
  // 2. Verify release-local evaluations.
  // 3. Recover both views from retained evaluations.
  it.effect(
    'replays each pin independently through delayed changes, removals and recovery',
    () => {
      const histories = new Map<number, IEvaluatedServiceCommand[]>();
      return Effect.gen(function* () {
        const db = yield* openHarnessDb(serviceChainDbConfig);
        const key = { systemId: system.name, serviceName: 'search' };
        const team = {
          systemId: system.name,
          aggregateName: 'team',
          aggregateId: 'red',
        };
        const openRelease = Effect.fn(function* (props: {
          serviceRelease: typeof directorySearchV1 | typeof directorySearchV2;
          aggregateVersion: number;
        }) {
          const { serviceRelease, aggregateVersion } = props;
          const source = { ...team, aggregateVersion };
          const [binding] = getAggregateSelectionSubscriptions(
            registered,
            source,
          );
          assert.isDefined(binding);
          return {
            source,
            binding,
            serviceRelease,
            repo: yield* openSearch,
            key: { ...key, serviceVersion: serviceRelease.version },
          };
        });
        const earlier = yield* openRelease({
          serviceRelease: directorySearchV1,
          aggregateVersion: 2,
        });
        const current = yield* openRelease({
          serviceRelease: directorySearchV2,
          aggregateVersion: 3,
        });
        const original = { ...offer, modelName: 'teamInvitation', version: 1 };
        const omitted = { ...original, id: 'inv_omitted' };
        const kept = { ...original, id: 'inv_saved' };
        const updated = { ...original, role: 'admin' };
        const late = { ...original, status: 'revoked' };
        const returned = { ...omitted, expiresAt: 200 };
        const replacement = [updated, kept];
        const baseline = (
          sourceIndex: number,
          upserted: readonly IEncodedResourceShape[],
        ) => [
          {
            _tag: 'Initial' as const,
            previousEndCommandId: null,
            sourceIndex,
            changes: { upserted, deleted: [] },
          },
        ];
        const delayed = [
          {
            _tag: 'Delta',
            previousSourceIndex: 5,
            sourceIndex: 7,
            changes: {
              upserted: [late],
              deleted: [{ modelName: kept.modelName, id: kept.id }],
            },
          },
          {
            _tag: 'Delta',
            previousSourceIndex: 7,
            sourceIndex: 8,
            changes: { upserted: [returned], deleted: [] },
          },
        ] as const;
        const replay = {
          execution: yield* Semaphore.make(1),
          commitWithRecovery: identity,
          source: 'pull' as const,
        };
        const chain = { db, key, registered, commitWithRecovery: identity };

        // 1 — Every release follows the same finalized positions.
        const rows: IServiceCommandOccurrence[] = [];
        for (const [owner, inputs, currentOffers] of [
          [earlier, baseline(5, [original, kept, omitted]), []],
          [earlier, [delayed[0]], []],
          [current, baseline(9, replacement), replacement],
          [earlier, [delayed[1]], replacement],
        ] as const) {
          const { source, binding } = owner;
          const assigned = yield* admitAggregateSelectionBatch({
            ...chain,
            delivery: { binding, source, inputs },
          });
          expect(assigned.map(row => row.destinationIndex)).toEqual(
            inputs.map((_, index) => rows.length + index + 1),
          );
          const page = yield* readReplayCommandsPage(db, key, {
            afterIndex: rows.length,
          });
          const admitted = page.rows.map(({ row }) => row);
          expect(admitted).toHaveLength(inputs.length);
          rows.push(...admitted);
          for (const release of [current, earlier]) {
            yield* replayCommands({
              ...replay,
              db: release.repo,
              key: release.key,
              rows: admitted,
            });
          }
          expect(yield* readOffers(current.repo)).toEqual(
            currentOffers.map(resource => ({ aggregateId: 'red', resource })),
          );
        }

        // 2 — Updates from the other pin advance without operations.
        expect(
          rows.map(
            row => row.origin === 'subscription' && row.publisherVersion,
          ),
        ).toEqual([2, 2, 3, 2]);
        for (const { key, repo, source } of [earlier, current]) {
          const history = [];
          for (const command of rows) {
            const evaluated = yield* readEvaluatedCommand({
              db: repo,
              key,
              serviceIndex: command.serviceIndex,
              command,
            });
            assert(command.origin === 'subscription');
            expect(command).not.toHaveProperty('serviceVersion');
            expect(command).not.toHaveProperty('outcome');
            expect(evaluated.outcome).toEqual({
              _tag: 'Success',
              success: null,
              finalizedAt: command.admittedAt,
            });
            if (command.publisherVersion !== source.aggregateVersion) {
              expect(evaluated.operations).toEqual([]);
            }
            history.push(evaluated);
          }
          histories.set(key.serviceVersion, history);
        }

        // 3 — Reconstructed views retain the rows selected by their own pins.
        for (const [release, expected] of [
          [earlier, [late, returned]],
          [current, replacement],
        ] as const) {
          const db = yield* openSearch;
          yield* replayCommands({ ...replay, db, key: release.key, rows });
          for (const actual of [release.repo, db]) {
            expect(yield* readOffers(actual)).toEqual(
              expected.map(resource => ({ aggregateId: 'red', resource })),
            );
          }
        }
      }).pipe(
        Effect.provideService(ServiceChains, {
          getRepo: () => Effect.die('Unexpected ServiceChain lookup'),
        }),
        Effect.provideService(ServiceVersionChains, {
          getRepo: ({ key }) =>
            Effect.succeed({
              getEvaluatedCommand: async ({ serviceIndex }) => ({
                result: {
                  _tag: 'Success',
                  success:
                    histories.get(key.serviceVersion)?.[serviceIndex - 1] ??
                    null,
                },
                telemetry: { logs: [], spans: [], links: [] },
              }),
              getEvaluatedCommandPage: () =>
                Promise.reject(new Error('Unexpected history page')),
              getRepoTableRows: () =>
                Promise.reject(new Error('Unexpected table read')),
            }),
        }),
        Effect.provide(Layer.effectContext(managedRuntime.contextEffect)),
      );
    },
  );
});
