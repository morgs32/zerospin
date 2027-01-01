import { assert, describe, expect, it } from '@effect/vitest';
import { makeResourceDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { executeQuerySelection } from '@zerospin/core/models/reads/executeQuerySelection';
import { resolveModels } from '@zerospin/core/models/selectionModels';
import type { IAnyModels } from '@zerospin/core/models/types';
import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { getAggregateSelectionSubscriptions } from '@zerospin/core/system/selectionSubscriptions';
import { openHarnessDb } from '@zerospin/core/testing/systemHarness/openHarnessDb';
import { makeZerospinError } from '@zerospin/error';
import { makeSystem, makeSystemSpec } from '@zerospin/sdk/server';
import { makeSelectionFanoutQueue } from '@zerospin/system-worker/makeSelectionFanoutQueue/makeSelectionFanoutQueue';
import { Deferred, Effect, Exit, Layer, Semaphore } from 'effect';
import { identity } from 'effect/Function';
import * as TestClock from 'effect/testing/TestClock';
import { afterAll, vi } from 'vitest';

/* oxlint-disable eslint/no-restricted-imports -- Exercise Team admission, materialization and Users delivery together. */
import { replayCommands } from '../../../packages/owner-release-worker/src/AggregateVersionRepo/replayCommands/replayCommands.ts';
import { admitDirectAggregateCommandTx } from '../../../packages/system-worker/src/AggregateChain/admitDirectAggregateCommandTx.ts';
import { aggregateChainDbConfig } from '../../../packages/system-worker/src/AggregateChain/aggregateChainDbConfig.ts';
import { readAdmittedAggregateCommand } from '../../../packages/system-worker/src/AggregateChain/readAdmittedAggregateCommand.ts';
import { readDeliverableAggregateCommand } from '../../../packages/system-worker/src/AggregateChain/readDeliverableAggregateCommand.ts';
import { recordOriginalCommandOutcomeTx } from '../../../packages/system-worker/src/AggregateChain/recordOriginalCommandOutcomeTx.ts';
import { aggregateVersionRepoDbConfig } from '../../../packages/system-worker/src/AggregateVersionRepo/aggregateVersionRepoDbConfig.ts';
import { materializeCommandTx } from '../../../packages/system-worker/src/AggregateVersionRepo/materializeCommandTx.ts';
import { readSelectionAssignments } from '../../../packages/system-worker/src/commandOperations/selectionAssignments.ts';
import { serviceSelectionWhere } from '../../../packages/system-worker/src/makeSelectionFanoutQueue/selectionBindingColumns.ts';
import { AggregateChains } from '../../../packages/system-worker/src/repoServices/AggregateChains.ts';
import { AggregateVersionChains } from '../../../packages/system-worker/src/repoServices/AggregateVersionChains.ts';
import { ServiceVersionChains } from '../../../packages/system-worker/src/repoServices/ServiceVersionChains.ts';
import { admitAggregateSelectionBatch } from '../../../packages/system-worker/src/ServiceChain/admitAggregateSelection.ts';
import { serviceChainDbConfig } from '../../../packages/system-worker/src/ServiceChain/serviceChainDbConfig.ts';
import { serviceVersionRepoDbConfig } from '../../../packages/system-worker/src/ServiceVersionRepo/serviceVersionRepoDbConfig.ts';
import { membershipV1 } from '../src/zerospin/models/membershipV1.ts';
import { teamInvitationV1 } from '../src/zerospin/models/teamInvitationV1.ts';
import { system as chatroom } from '../src/zerospin/system.ts';
import { teamV2 } from '../src/zerospin/teamV2.ts';
import { usersV1 } from '../src/zerospin/usersV1.ts';

import { admittedAssignments } from './selection/admittedAssignments.ts';
import { dualPublisherTeamV3 } from './selection/dualPublisherTeamV3.ts';
/* oxlint-enable eslint/no-restricted-imports */
import { enrollFixtureSelection } from './selection/enrollFixtureSelection.ts';
import { inviteeAccess, inviteeSession } from './selection/inviteeSession.ts';
import { openInvitationTeam } from './selection/openInvitationTeam.ts';
import { openSelectionAlarms } from './selection/openSelectionAlarms.ts';
import { selectionExecution } from './selection/selectionExecution.ts';

vi.mock('cloudflare:workers', () => ({ env: {} }));

const system = makeSystem({
  ...chatroom,
  aggregates: {
    ...chatroom.aggregates,
    team: {
      scheduleDispatcher: 2,
      releases: {
        ...chatroom.aggregates.team.releases,
        3: dualPublisherTeamV3,
      },
    },
  },
});
const { managedRuntime } = makeConfig({ system });
afterAll(() => managedRuntime.dispose());
const registered = makeSystemSpec({ system });
const address = {
  aggregateName: 'team',
  aggregateId: 'red',
  aggregateVersion: 2,
};
const source = { systemId: system.name, ...address };
const binding = getAggregateSelectionSubscriptions(registered, source)[0]!;
const materialization = {
  key: source,
  aggregateRelease: teamV2,
  mode: 'original',
  commitWithRecovery: identity,
  selectionBacklogLimit: 2,
} as const;
const {
  selections,
  pendingChanges,
  materializationHead,
  aggregateVersionChainOutbox,
} = aggregateVersionRepoDbConfig.schema;

const systemActor = {
  origin: 'direct',
  contractVersion: 1,
} as const;

describe('Aggregate selection backlog', () => {
  it.effect(
    'counts each of 64 Team commits once when both selected graphs change',
    () =>
      Effect.gen(function* () {
        const recipients = Array.from({ length: 65 }, (_, i) => String(i + 1));
        const { db } = yield* openInvitationTeam(recipients);
        for (const actorName of ['invitationPublisher', 'directoryPublisher']) {
          yield* enrollFixtureSelection(
            db,
            {
              ...binding,
              aggregateVersion: 3,
              actorName,
              namespace: actorName,
            },
            dualPublisherTeamV3,
          );
        }

        for (const [offset, userId] of recipients.entries()) {
          const aggregateIndex = offset + 1;
          const commit = materializeCommandTx(db, {
            mode: 'original',
            commitWithRecovery: identity,
            key: { ...source, aggregateVersion: 3 },
            aggregateRelease: dualPublisherTeamV3,
            row: {
              ...address,
              ...inviteeSession(address.aggregateId, userId),
              aggregateVersion: 3,
              commandName: 'acceptInvitation',
              contractVersion: 1,
              aggregateIndex,
              id: `cmd_${userId}`,
              payload: JSON.stringify({
                invitationId: `inv_${userId}`,
                userId,
              }),
              outcome: null,
            },
          });
          if (aggregateIndex === 65) {
            const refused = yield* Effect.exit(commit);
            expect(Exit.findErrorOption(refused)).toMatchObject({
              value: {
                code: 'selection-backlog-full',
                extra: { retryable: true },
              },
            });
          } else {
            const committed = yield* commit;
            expect(committed?.outcome._tag).toBe('Success');
          }
        }
        expect(
          db.select().from(materializationHead).get()?.aggregateIndex,
        ).toBe(64);
        expect(db.select().from(selections).all()).toMatchObject([
          { tip: 64 },
          { tip: 64 },
        ]);
        const pending = db
          .select()
          .from(pendingChanges)
          .orderBy(pendingChanges.sourceIndex)
          .all();
        expect(pending.map(change => change.sourceIndex)).toEqual(
          recipients.slice(0, 64).flatMap((_, i) => [i + 1, i + 1]),
        );
      }).pipe(
        Effect.provide(Layer.effectContext(managedRuntime.contextEffect)),
      ),
    25000,
  );

  it.effect(
    'returns from cold recovery as soon as one selection frees capacity',
    () =>
      Effect.gen(function* () {
        const team = yield* openInvitationTeam(['amy']);
        const users = { ...binding, aggregateVersion: 3 };
        const search = {
          ...users,
          actorName: 'directoryPublisher',
          namespace: 'directoryPublisher',
          serviceName: 'search',
        };
        // Only Users sees Amy's acceptance. Search enrolls just before Dan joins.
        for (const [subscriber, aggregateIndex, command] of [
          [
            users,
            1,
            {
              ...inviteeSession(address.aggregateId, 'amy'),
              commandName: 'acceptInvitation',
              contractVersion: 1,
              payload: JSON.stringify({
                invitationId: 'inv_amy',
                userId: 'amy',
              }),
            },
          ],
          [
            search,
            2,
            {
              ...systemActor,
              commandName: 'addTeamMember',
              payload: JSON.stringify({ userId: 'dan' }),
            },
          ],
        ] as const) {
          yield* enrollFixtureSelection(
            team.db,
            subscriber,
            dualPublisherTeamV3,
          );
          const committed = yield* materializeCommandTx(team.db, {
            ...materialization,
            key: { ...source, aggregateVersion: 3 },
            aggregateRelease: dualPublisherTeamV3,
            row: {
              ...address,
              ...command,
              aggregateVersion: 3,
              aggregateIndex,
              id: `cmd_${aggregateIndex}`,
              outcome: null,
            },
          }).pipe(
            Effect.provide(Layer.effectContext(managedRuntime.contextEffect)),
          );
          expect(committed?.outcome._tag).toBe('Success');
        }
        yield* team.reopen;
        const { db } = team;
        const pending = () =>
          db
            .select()
            .from(pendingChanges)
            .orderBy(pendingChanges.sourceIndex)
            .all();
        const full = pending();
        expect(full).toMatchObject([{ sourceIndex: 1 }, { sourceIndex: 2 }]);
        const held = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const queue = makeSelectionFanoutQueue({
          db,
          recoveryRegistry: (yield* openSelectionAlarms).recoveryRegistry,
          admitAggregateSelection: offer =>
            Effect.gen(function* () {
              if (offer.inputs[0]?.sourceIndex === 2) {
                yield* Deferred.succeed(held, undefined);
                yield* Deferred.await(release);
              }
              return admittedAssignments(offer);
            }),
        });
        const draining = yield* Effect.forkChild(
          queue.drainBacklog(materialization.selectionBacklogLimit),
        );
        yield* Deferred.await(held);
        expect(yield* queue.catchup(users)).toBe(1);
        // Let runnable fibers settle without reaching the RPC deadline.
        yield* TestClock.adjust(1);
        expect(draining.pollUnsafe()).toMatchObject({ _tag: 'Success' });
        expect(pending()).toEqual([full[1]]);
        // A different pull can reach its waiter after Users already freed the slot.
        const late = yield* Effect.forkChild(
          queue.drainBacklog(materialization.selectionBacklogLimit),
        );
        yield* TestClock.adjust(1);
        expect(late.pollUnsafe()).toMatchObject({ _tag: 'Success' });
        yield* Deferred.succeed(release, undefined);
        expect(yield* queue.catchup(search)).toBe(2);
        expect(pending()).toEqual([]);
      }),
  );

  it.effect(
    'drains a full backlog during cold replay before the Team alarm can run',
    () =>
      Effect.gen(function* () {
        const recipients = Array.from({ length: 65 }, (_, i) => String(i + 1));
        const team = yield* openInvitationTeam(recipients);
        yield* enrollFixtureSelection(team.db, binding, teamV2);
        const rows = recipients.map(
          (userId, i) =>
            ({
              ...address,
              ...inviteeSession(address.aggregateId, userId),
              aggregateVersion: 3,
              commandName: 'acceptInvitation',
              contractVersion: 1,
              aggregateIndex: i + 1,
              id: `cmd_${userId}`,
              payload: JSON.stringify({
                invitationId: `inv_${userId}`,
                userId,
              }),
              outcome: {
                _tag: 'Success',
                success: null,
                finalizedAt: new Date(i + 1),
              },
            }) as const,
        );
        const execution = yield* Semaphore.make(1);
        const pull = {
          source: 'pull',
          key: source,
          execution,
          commitWithRecovery: identity,
        } as const;
        yield* replayCommands({
          ...pull,
          db: team.db,
          rows: rows.slice(0, 64),
        });
        const full = team.db.select().from(pendingChanges).all();
        expect(full).toHaveLength(64);
        const offline = makeSelectionFanoutQueue({
          db: team.db,
          recoveryRegistry: (yield* openSelectionAlarms).recoveryRegistry,
          admitAggregateSelection: () =>
            Effect.fail(makeZerospinError('users-unavailable')),
        });
        const blocked = yield* Effect.exit(
          replayCommands({
            ...pull,
            db: team.db,
            rows: rows.slice(64),
            selectionFanout: offline,
          }),
        );
        expect(Exit.findErrorOption(blocked)).toMatchObject({
          value: { code: 'selection-backlog-full' },
        });
        expect(
          team.db.select().from(materializationHead).get()?.aggregateIndex,
        ).toBe(64);
        expect(team.db.select().from(pendingChanges).all()).toEqual(full);
        yield* team.reopen;
        const delivered: number[] = [];
        const { db } = team;
        const selectionFanout = makeSelectionFanoutQueue({
          db,
          recoveryRegistry: (yield* openSelectionAlarms).recoveryRegistry,
          admitAggregateSelection: offer =>
            Effect.sync(() => {
              delivered.push(...offer.inputs.map(input => input.sourceIndex));
              return admittedAssignments(offer);
            }),
        });

        // Startup pulls the next finalized command before the alarm is allowed
        // to run. Only the pull itself can free capacity for this command.
        const pending = { ...pull, db, rows: rows.slice(64), selectionFanout };
        yield* replayCommands(pending);
        expect(
          db.select().from(materializationHead).get()?.aggregateIndex,
        ).toBe(65);
        expect(delivered.length).toBeGreaterThan(1);
        expect(yield* selectionFanout.catchup(binding)).toBe(65);
        expect(delivered).toEqual(Array.from({ length: 66 }, (_, i) => i));
        expect(db.select().from(pendingChanges).all()).toEqual([]);
      }).pipe(
        Effect.provideService(AggregateChains, {
          getRepo: () => Effect.die('Unexpected push'),
        }),
        Effect.provideService(AggregateVersionChains, {
          getRepo: () =>
            Effect.succeed({
              getEvaluatedCommand: async () => ({
                result: { _tag: 'Success', success: null },
                telemetry: { logs: [], spans: [], links: [] },
              }),
              getEvaluatedCommandPage: () =>
                Promise.reject(new Error('Unexpected history page')),
              getRepoTableRows: () =>
                Promise.reject(new Error('Unexpected table read')),
            }),
        }),
        Effect.provide(Layer.effectContext(managedRuntime.contextEffect)),
      ),
    // Filling the full 64-commit window can take over five seconds in CI.
    15000,
  );

  it.effect(
    'retains admitted Team commands at capacity until Users acknowledges the pending updates',
    () =>
      Effect.gen(function* () {
        const chain = yield* openHarnessDb(aggregateChainDbConfig);
        chain
          .insert(aggregateChainDbConfig.schema.commandProgress)
          .values({
            singleton: 1,
            aggregateName: address.aggregateName,
            admittedThroughIndex: 0,
            compactedThroughIndex: 0,
            finalizedThroughIndex: 0,
            lastUuidV7: null,
          })
          .run();
        const team = yield* openInvitationTeam();
        yield* enrollFixtureSelection(team.db, binding, teamV2);
        const nextCommand = () => {
          const next = readDeliverableAggregateCommand(chain);
          assert.isDefined(next);
          const admitted = readAdmittedAggregateCommand(next, source);
          return 'claims' in admitted
            ? { ...admitted, actorAccess: inviteeAccess }
            : admitted;
        };

        for (const [commandName, userId] of [
          ['acceptInvitation', 'amy'],
          ['acceptInvitation', 'bob'],
          ['addTeamMember', 'dan'],
          ['acceptInvitation', 'cyd'],
        ] as const) {
          yield* admitDirectAggregateCommandTx(chain, {
            key: source,
            systemSpec: registered,
            command:
              commandName === 'addTeamMember'
                ? {
                    ...address,
                    ...systemActor,
                    commandName,
                    payload: JSON.stringify({ userId }),
                  }
                : {
                    ...address,
                    origin: 'direct',
                    actorName: 'invitee',
                    actorVersion: 1,
                    claims: { identity: { userId }, claims: {} },
                    commandName,
                    contractVersion: 1,
                    payload: JSON.stringify({
                      invitationId: `inv_${userId}`,
                      userId,
                    }),
                  },
          });
        }

        for (const aggregateIndex of [1, 2]) {
          const committed = yield* materializeCommandTx(team.db, {
            ...materialization,
            row: nextCommand(),
          });
          assert.isDefined(committed);
          expect(committed.outcome._tag).toBe('Success');
          recordOriginalCommandOutcomeTx(
            chain,
            [aggregateIndex],
            [committed],
            source,
          );
        }
        const pending = () =>
          team.db
            .select()
            .from(pendingChanges)
            .orderBy(pendingChanges.sourceIndex)
            .all();
        const full = pending();
        expect(full).toMatchObject([
          { sourceIndex: 1, previousSourceIndex: 0 },
          { sourceIndex: 2, previousSourceIndex: 1 },
        ]);
        yield* team.reopen;
        expect(pending()).toEqual(full);

        const db = yield* openHarnessDb(serviceChainDbConfig);
        const key = { systemId: system.name, serviceName: 'users' };
        const ownedModels: IAnyModels = usersV1.models;
        const repo = yield* openHarnessDb(
          makeResourceDbConfig({
            models: ownedModels,
            subscriptions: usersV1.subscriptions,
            otherTables: serviceVersionRepoDbConfig.tables,
          }),
        );
        const { executeCommandOutbox, applied } = selectionExecution({
          db,
          repo,
          key,
          serviceRelease: usersV1,
          managedRuntime,
        });
        let loseReply = false;
        const queue = makeSelectionFanoutQueue({
          db: team.db,
          recoveryRegistry: (yield* openSelectionAlarms).recoveryRegistry,
          admitAggregateSelection: delivery =>
            admitAggregateSelectionBatch({
              db,
              key,
              registered,
              commitWithRecovery: identity,
              delivery: { source, ...delivery },
            }).pipe(
              Effect.flatMap(assignments =>
                loseReply
                  ? Effect.fail(makeZerospinError('users-unavailable'))
                  : Effect.succeed(assignments),
              ),
              Effect.provideService(ServiceVersionChains, {
                getRepo: () => Effect.die('Unexpected compacted history'),
              }),
            ),
        });
        const [subscriber] = queue.due();
        assert.isDefined(subscriber);
        expect(yield* queue.deliver(subscriber)).toBe(0);
        yield* executeCommandOutbox.drain(1);
        // Drop the reply after the Chain commits both deltas. The publisher
        // still counts both positions until it recovers their assignments.
        loseReply = true;
        const outage = yield* Effect.exit(queue.deliver(subscriber));
        expect(Exit.findErrorOption(outage)).toMatchObject({
          value: { code: 'users-unavailable' },
        });
        const [, assigned, second] = readSelectionAssignments({
          db,
          binding,
          through: 2,
          streamWhere: serviceSelectionWhere,
        });
        expect(second).toMatchObject({ sourceIndex: 2, destinationIndex: 3 });
        expect(assigned).toMatchObject({ sourceIndex: 1, destinationIndex: 2 });
        expect(applied).toHaveLength(1);
        expect(pending()).toEqual(full);

        // Dan's membership doesn't affect the invitation selection.
        const added = yield* materializeCommandTx(team.db, {
          ...materialization,
          row: nextCommand(),
        });
        assert.isDefined(added);
        expect(added.outcome._tag).toBe('Success');
        recordOriginalCommandOutcomeTx(chain, [3], [added], source);

        const state = () => ({
          members: team.db.select().from(membershipV1.drizzleSchema).all(),
          invitations: team.db
            .select()
            .from(teamInvitationV1.drizzleSchema)
            .all(),
          head: team.db.select().from(materializationHead).get(),
          publications: team.db
            .select()
            .from(aggregateVersionChainOutbox)
            .all(),
          selection: team.db.select().from(selections).get(),
          pending: pending(),
          command: nextCommand(),
        });
        const before = state();
        expect(before.members).toContainEqual(
          expect.objectContaining({ userId: 'dan' }),
        );
        expect(before.head?.aggregateIndex).toBe(3);
        expect(before.selection?.tip).toBe(2);
        expect(before.pending).toEqual(full);
        const blocked = yield* Effect.exit(
          materializeCommandTx(team.db, {
            ...materialization,
            row: before.command,
          }),
        );
        expect(Exit.findErrorOption(blocked)).toMatchObject({
          value: { code: 'selection-backlog-full', extra: { retryable: true } },
        });
        expect(state()).toEqual(before);

        loseReply = false;
        expect(yield* queue.catchup(binding)).toBe(2);
        expect(pending()).toEqual([]);
        const resumed = yield* materializeCommandTx(team.db, {
          ...materialization,
          row: nextCommand(),
        });
        assert.isDefined(resumed);
        expect(resumed).toMatchObject({
          id: before.command.id,
          aggregateIndex: 4,
          outcome: { _tag: 'Success', success: null },
        });
        recordOriginalCommandOutcomeTx(chain, [4], [resumed], source);
        expect(readDeliverableAggregateCommand(chain)).toBeUndefined();
        expect(pending()).toMatchObject([
          { sourceIndex: 4, previousSourceIndex: 2 },
        ]);
        expect(yield* queue.deliver(subscriber)).toBe(4);
        expect(pending()).toEqual([]);
        expect(applied).toHaveLength(1);
        for (const index of [2, 3, 4]) yield* executeCommandOutbox.drain(index);
        expect(applied).toMatchObject([
          { sourceIndex: 0, serviceIndex: 1 },
          { sourceIndex: 1, serviceIndex: 2, id: assigned?.id },
          { sourceIndex: 2, serviceIndex: 3, id: second?.id },
          { sourceIndex: 4, serviceIndex: 4 },
        ]);
        const query = makeQueryDbVersion(usersV1);
        const invitations = yield* executeQuerySelection({
          db: repo,
          ...resolveModels(usersV1),
          selection: query.findMany(teamInvitationV1, {
            orderBy: { id: 'asc' },
          }),
        });
        expect(invitations).toMatchObject([
          {
            aggregateId: 'red',
            resource: { id: 'inv_amy', status: 'accepted' },
          },
          {
            aggregateId: 'red',
            resource: { id: 'inv_bob', status: 'accepted' },
          },
          {
            aggregateId: 'red',
            resource: { id: 'inv_cyd', status: 'accepted' },
          },
        ]);
      }).pipe(
        Effect.provide(Layer.effectContext(managedRuntime.contextEffect)),
      ),
  );
});
