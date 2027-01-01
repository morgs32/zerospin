import { assert, describe, expect, it } from '@effect/vitest';
import { authorizeActor } from '@zerospin/core/actor/authorizeActor';
import { makeResourceDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { executeQuerySelection } from '@zerospin/core/models/reads/executeQuerySelection';
import {
  resolveModels,
  visibleModels,
} from '@zerospin/core/models/selectionModels';
import type { IAnyModels } from '@zerospin/core/models/types';
import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { getAggregateSelectionSubscriptions } from '@zerospin/core/system/selectionSubscriptions';
import { openHarnessDb } from '@zerospin/core/testing/systemHarness/openHarnessDb';
import {
  defineServiceContract,
  makeContract,
  modelId,
  prefixId,
  whereSource,
} from '@zerospin/sdk';
import {
  makeService,
  makeSystem,
  makeSystemSpec,
  upgradeService,
} from '@zerospin/sdk/server';
import { sql } from 'drizzle-orm';
import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Fiber from 'effect/Fiber';
import { identity } from 'effect/Function';
import * as Layer from 'effect/Layer';
import { afterAll, vi } from 'vitest';

/* oxlint-disable eslint/no-restricted-imports -- Drive ServiceChain and ServiceVersionRepo with the Team release. */
import { materializeCommandTx } from '../../../packages/owner-release-worker/src/ServiceVersionRepo/materializeCommandTx.ts';
import { readPage } from '../../../packages/owner-release-worker/src/ServiceVersionRepo/readPage.ts';
import { readSelectionAssignments } from '../../../packages/system-worker/src/commandOperations/selectionAssignments.ts';
import { aggregateSelectionWhere } from '../../../packages/system-worker/src/makeSelectionFanoutQueue/selectionBindingColumns.ts';
import { ServiceVersionChains } from '../../../packages/system-worker/src/repoServices/ServiceVersionChains.ts';
import { importBranchPage } from '../../../packages/system-worker/src/resourceBranch/importBranchPage.ts';
import {
  admitAggregateSelection,
  admitAggregateSelectionBatch,
} from '../../../packages/system-worker/src/ServiceChain/admitAggregateSelection.ts';
import { admitDirectServiceCommandTx } from '../../../packages/system-worker/src/ServiceChain/admitDirectServiceCommandTx.ts';
import { readServiceCommandOccurrence } from '../../../packages/system-worker/src/ServiceChain/readServiceCommandOccurrence.ts';
import { serviceChainDbConfig } from '../../../packages/system-worker/src/ServiceChain/serviceChainDbConfig.ts';
import { serviceVersionRepoDbConfig } from '../../../packages/system-worker/src/ServiceVersionRepo/serviceVersionRepoDbConfig.ts';
import { membershipV1 } from '../src/zerospin/models/membershipV1.ts';
import {
  teamInvitation,
  teamInvitationV1,
} from '../src/zerospin/models/teamInvitationV1.ts';

import { directoryTeamV2 } from './selection/directoryTeamV2.ts';
/* oxlint-enable eslint/no-restricted-imports */
import { directoryUsers } from './selection/directoryUsersV1.ts';
import { directoryUsersV2 } from './selection/directoryUsersV2.ts';
import { evaluateAggregateSelectionBatch } from './selection/evaluateAggregateSelection.ts';
import { invitationObservationV1 } from './selection/invitationObservationV1.ts';
import { selectionExecution } from './selection/selectionExecution.ts';

vi.mock('cloudflare:workers', () => ({ env: {} }));

const system = makeSystem({
  name: 'chatroom',
  aggregates: { team: { releases: { 2: directoryTeamV2 } } },
  services: { users: { releases: { 1: directoryUsers, 2: directoryUsersV2 } } },
});
const { managedRuntime } = makeConfig({ system });
afterAll(() => managedRuntime.dispose());
const registered = makeSystemSpec({ system });
const source = {
  systemId: system.name,
  aggregateName: 'team',
  aggregateId: 'red',
  aggregateVersion: 2,
};
const key = { systemId: system.name, serviceName: 'users' };
const current = { ...key, serviceVersion: 1 };
const query = makeQueryDbVersion(directoryUsers);
const ownedModels: IAnyModels = directoryUsers.models;
const openUsers = openHarnessDb(
  makeResourceDbConfig({
    models: ownedModels,
    subscriptions: directoryUsers.subscriptions,
    otherTables: serviceVersionRepoDbConfig.tables,
  }),
);
const member = {
  modelName: 'membership',
  version: 1,
  id: 'mem_alice',
  userId: 'alice',
  createdAt: new Date(0),
  updatedAt: new Date(0),
};
const invitation = {
  modelName: 'teamInvitation',
  version: 1,
  id: 'inv_bob',
  requestedByUserId: 'alice',
  targetEmail: null,
  targetUserId: 'bob',
  role: 'member',
  status: 'pending',
  expiresAt: 100,
  respondedByUserId: null,
  createdAt: new Date(0),
  updatedAt: new Date(0),
};

describe('Users directory history', () => {
  // 1. Hold the original start and recover its assignment after a lost reply.
  // 2. Check predecessors across the end and restart at the same position.
  // 3. Release the delayed requests and check that retries preserve their assignments.
  // 4. Refuse a conflicting end and verify readiness through the successor delta.
  // 5. End Red and verify that replay preserves Blue’s rows.
  it.effect(
    'keeps exact retry assignments across a same-position end and restart',
    () =>
      Effect.gen(function* () {
        const db = yield* openHarnessDb(serviceChainDbConfig);
        const [binding] = getAggregateSelectionSubscriptions(
          registered,
          source,
        );
        assert.isDefined(binding);
        const armRecovery = vi.fn();
        const commitWithRecovery = <A, E, R>(
          transaction: Effect.Effect<A, E, R>,
        ) => {
          armRecovery();
          return transaction;
        };
        const admission = { db, registered, key, commitWithRecovery };
        const delivery = { source, binding };
        const initial = {
          _tag: 'Initial',
          sourceIndex: 5,
          previousEndCommandId: null,
          changes: { upserted: [member], deleted: [] },
        } as const;

        // 1 — Hold the original before admission, then discard the committed reply.
        const releaseOriginals = yield* Deferred.make<void>();
        const initialEntered = yield* Deferred.make<void>();
        const delayedInitial = yield* Deferred.succeed(
          initialEntered,
          undefined,
        ).pipe(
          Effect.andThen(Deferred.await(releaseOriginals)),
          Effect.andThen(
            admitAggregateSelection({
              ...admission,
              delivery: { ...delivery, input: initial },
            }),
          ),
          Effect.forkScoped,
        );
        yield* Deferred.await(initialEntered);
        // Drop the committed reply, then retry the original input.
        yield* admitAggregateSelection({
          ...admission,
          delivery: { ...delivery, input: initial },
        });
        const first = yield* admitAggregateSelection({
          ...admission,
          delivery: { ...delivery, input: initial },
        });

        // 2 — Only the matching start and end IDs can close and reopen the interval.
        const end = {
          _tag: 'End',
          sourceIndex: 5,
          startCommandId: first.id,
        } as const;
        const missingPredecessor = yield* Effect.exit(
          admitAggregateSelection({
            ...admission,
            delivery: {
              ...delivery,
              input: { ...end, startCommandId: 'cmd_unrelated' },
            },
          }),
        );
        expect(Exit.findErrorOption(missingPredecessor)).toMatchObject({
          _tag: 'Some',
          value: { code: 'selection-predecessor-mismatch' },
        });
        const endEntered = yield* Deferred.make<void>();
        const delayedEnd = yield* Deferred.succeed(endEntered, undefined).pipe(
          Effect.andThen(Deferred.await(releaseOriginals)),
          Effect.andThen(
            admitAggregateSelection({
              ...admission,
              delivery: { ...delivery, input: end },
            }),
          ),
          Effect.forkScoped,
        );
        yield* Deferred.await(endEntered);
        yield* admitAggregateSelection({
          ...admission,
          delivery: { ...delivery, input: end },
        });
        const stopped = yield* admitAggregateSelection({
          ...admission,
          delivery: { ...delivery, input: end },
        });
        expect(
          readSelectionAssignments({
            db,
            binding,
            through: 5,
            streamWhere: aggregateSelectionWhere,
          }),
        ).toEqual([]);
        const staleStart = yield* Effect.exit(
          admitAggregateSelection({
            ...admission,
            delivery: {
              ...delivery,
              input: { ...initial, previousEndCommandId: first.id },
            },
          }),
        );
        expect(Exit.findErrorOption(staleStart)).toMatchObject({
          _tag: 'Some',
          value: { code: 'selection-predecessor-mismatch' },
        });
        const successor = { ...initial, previousEndCommandId: stopped.id };
        const resumed = yield* admitAggregateSelection({
          ...admission,
          delivery: { ...delivery, input: successor },
        });

        expect(new Set([first.id, stopped.id, resumed.id]).size).toBe(3);
        expect([
          first.destinationIndex,
          stopped.destinationIndex,
          resumed.destinationIndex,
        ]).toEqual([1, 2, 3]);
        const beforeRetries = armRecovery.mock.calls.length;

        // 3 — Deliver the held requests after the successor commits.
        yield* Deferred.succeed(releaseOriginals, undefined);
        expect(yield* Fiber.join(delayedInitial)).toEqual(first);
        expect(yield* Fiber.join(delayedEnd)).toEqual(stopped);
        expect(
          yield* admitAggregateSelection({
            ...admission,
            delivery: { ...delivery, input: successor },
          }),
        ).toEqual(resumed);
        expect(armRecovery.mock.calls).toHaveLength(beforeRetries);

        // 4 — A conflicting retry cannot close the successor or change its readiness.
        const conflictingEnd = yield* Effect.exit(
          admitAggregateSelection({
            ...admission,
            delivery: { ...delivery, input: { ...end, sourceIndex: 6 } },
          }),
        );
        expect(conflictingEnd).toMatchObject({
          _tag: 'Failure',
          cause: { reasons: [{ error: { code: 'selection-end-conflict' } }] },
        });
        const delta = yield* admitAggregateSelection({
          ...admission,
          delivery: {
            ...delivery,
            input: {
              _tag: 'Delta',
              previousSourceIndex: 5,
              sourceIndex: 7,
              changes: { upserted: [], deleted: [] },
            },
          },
        });
        expect(
          readSelectionAssignments({
            db,
            binding,
            through: 5,
            streamWhere: aggregateSelectionWhere,
          }),
        ).toEqual([{ id: resumed.id, sourceIndex: 5, destinationIndex: 3 }]);
        expect(
          readSelectionAssignments({
            db,
            binding,
            through: 7,
            streamWhere: aggregateSelectionWhere,
          }),
        ).toEqual([
          { id: resumed.id, sourceIndex: 5, destinationIndex: 3 },
          { id: delta.id, sourceIndex: 7, destinationIndex: 4 },
        ]);

        // 5 — Replay Red’s end with both Teams enrolled and check Blue’s rows.
        const blue = { ...source, aggregateId: 'blue' };
        const [blueBinding] = getAggregateSelectionSubscriptions(
          registered,
          blue,
        );
        assert.isDefined(blueBinding);
        const blueStart = yield* admitAggregateSelection({
          ...admission,
          delivery: { source: blue, binding: blueBinding, input: initial },
        });
        const wrongTeam = yield* Effect.exit(
          admitAggregateSelection({
            ...admission,
            delivery: { source: blue, binding: blueBinding, input: end },
          }),
        );
        expect(Exit.findErrorOption(wrongTeam)).toMatchObject({
          _tag: 'Some',
          value: { code: 'selection-predecessor-mismatch' },
        });
        const redEnd = yield* admitAggregateSelection({
          ...admission,
          delivery: {
            ...delivery,
            input: { _tag: 'End', sourceIndex: 8, startCommandId: resumed.id },
          },
        });
        const { commands } = serviceChainDbConfig.schema;
        const history = db
          .select()
          .from(commands)
          .orderBy(commands.serviceIndex)
          .all()
          .map(row => readServiceCommandOccurrence(row, key));
        expect(history.map(command => command.id)).toEqual([
          first.id,
          stopped.id,
          resumed.id,
          delta.id,
          blueStart.id,
          redEnd.id,
        ]);
        expect(history[1]).toMatchObject({ commandName: 'endSubscription' });
        expect(history[2]?.payload).toEqual({
          subscription: binding.namespace,
          sourceAggregateId: source.aggregateId,
          rows: [member],
        });
        expect(history[1]?.payload).toEqual({
          subscription: binding.namespace,
          sourceAggregateId: source.aggregateId,
        });
        const users = yield* openUsers;
        for (const row of history) {
          assert(row.origin === 'subscription');
          const evaluated = yield* materializeCommandTx(users, {
            key: current,
            row,
            mode: 'replay',
            retainedCommand: null,
            commitWithRecovery: identity,
            serviceRelease: directoryUsers,
          });
          expect(evaluated?.outcome._tag).toBe('Success');
        }
        expect(
          yield* executeQuerySelection({
            db: users,
            ...resolveModels(directoryUsers),
            selection: query.findMany(membershipV1),
          }),
        ).toEqual([{ aggregateId: 'blue', resource: member }]);
      }).pipe(
        Effect.provide(Layer.effectContext(managedRuntime.contextEffect)),
      ),
  );

  it.effect(
    'replays an invitation observation at its original position with a flat Actor guard',
    () =>
      Effect.gen(function* () {
        const db = yield* openHarnessDb(serviceChainDbConfig);
        const [binding] = getAggregateSelectionSubscriptions(
          registered,
          source,
        );
        assert.isDefined(binding);
        const admission = { db, registered, key, commitWithRecovery: identity };
        yield* admitAggregateSelection({
          ...admission,
          delivery: {
            source,
            binding,
            input: {
              _tag: 'Initial',
              previousEndCommandId: null,
              sourceIndex: 7,
              changes: { upserted: [invitation, member], deleted: [] },
            },
          },
        });
        yield* admitDirectServiceCommandTx(
          db,
          {
            key,
            command: {
              serviceName: 'users',
              serviceVersion: 1,
              origin: 'direct',
              actorName: 'directoryReader',
              actorVersion: 1,
              claims: { identity: { userId: 'bob' }, claims: {} },
              commandName: 'observeInvitation',
              contractVersion: 1,
              payload: '{"observationId":"ivo_bob"}',
            },
          },
          registered,
        );
        yield* admitAggregateSelection({
          ...admission,
          delivery: {
            source,
            binding,
            input: {
              _tag: 'Delta',
              previousSourceIndex: 7,
              sourceIndex: 9,
              changes: {
                upserted: [
                  {
                    ...invitation,
                    status: 'revoked',
                    updatedAt: new Date(120),
                  },
                ],
                deleted: [{ modelName: member.modelName, id: member.id }],
              },
            },
          },
        });
        const { commands, selectionAssignments } = serviceChainDbConfig.schema;
        expect(
          db
            .select()
            .from(selectionAssignments)
            .orderBy(selectionAssignments.sourceIndex)
            .all(),
        ).toMatchObject([
          { sourceIndex: 7, destinationIndex: 1 },
          { sourceIndex: 9, destinationIndex: 3 },
        ]);
        const original = yield* openUsers;
        const inherited = yield* openUsers;
        const history = db
          .select()
          .from(commands)
          .orderBy(commands.serviceIndex)
          .all();
        expect(history).toHaveLength(3);
        const executed = [];
        for (const command of history) {
          const admitted = readServiceCommandOccurrence(command, key);
          const row =
            'claims' in admitted
              ? {
                  ...admitted,
                  actorAccess: yield* authorizeActor({
                    db: original,
                    release: directoryUsers,
                    actor: directoryUsers.actors.directoryReader,
                    facts: admitted.claims,
                    readAggregateApi: () =>
                      Effect.die('Unexpected remote read'),
                  }),
                }
              : admitted;
          const result = yield* materializeCommandTx(original, {
            row,
            key: current,
            ...(row.origin === 'subscription'
              ? { mode: 'replay' as const, retainedCommand: null }
              : { mode: 'original' as const }),
            commitWithRecovery: identity,
            serviceRelease: directoryUsers,
          });
          assert.isDefined(result);
          expect(result.outcome._tag).toBe('Success');
          if (row.serviceIndex === 1) {
            importBranchPage(
              inherited,
              visibleModels(directoryUsersV2),
              null,
              readPage(original, directoryUsers, null),
              serviceVersionRepoDbConfig.schema.materializationHead
                .serviceIndex,
            );
            expect(
              yield* executeQuerySelection({
                db: inherited,
                ...resolveModels(directoryUsers),
                selection: query.findMany(membershipV1),
              }),
            ).toEqual([{ aggregateId: 'red', resource: member }]);
            expect(
              yield* executeQuerySelection({
                db: inherited,
                ...resolveModels(directoryUsers),
                selection: query.findMany(teamInvitationV1),
              }),
            ).toEqual([{ aggregateId: 'red', resource: invitation }]);
            expect(
              yield* executeQuerySelection({
                db: inherited,
                ...resolveModels(directoryUsers),
                selection: query.findFirst(teamInvitationV1, {
                  where: whereSource(teamInvitationV1, {
                    aggregateId: 'red',
                    id: 'inv_bob',
                  }),
                  columns: { id: true },
                }),
              }),
            ).toEqual({ id: 'inv_bob' });
          } else {
            executed.push(
              row.origin === 'subscription'
                ? row
                : { ...row, outcome: result.outcome },
            );
          }
        }
        expect(
          original.select().from(teamInvitationV1.drizzleSchema).all(),
        ).toMatchObject([{ status: 'revoked' }]);
        expect(
          original.select().from(membershipV1.drizzleSchema).all(),
        ).toEqual([]);
        for (const row of executed) {
          const replayed = yield* materializeCommandTx(inherited, {
            key: { ...key, serviceVersion: 2 },
            mode: 'replay',
            row,
            retainedCommand: null,
            commitWithRecovery: identity,
            serviceRelease: directoryUsersV2,
          });
          assert.isDefined(replayed);
          if (row.serviceIndex === 2) {
            assert(row.origin !== 'subscription');
            expect(row.outcome).toEqual({
              _tag: 'Success',
              success: 'pending',
              finalizedAt: expect.any(Date),
            });
            expect(replayed.outcome).toEqual(row.outcome);
          }
          expect(replayed.outcome._tag).toBe('Success');
        }
        for (const users of [original, inherited]) {
          expect(
            users.select().from(invitationObservationV1.drizzleSchema).all(),
          ).toMatchObject([
            { id: 'ivo_bob', invitationId: 'inv_bob', status: 'pending' },
          ]);
        }
        expect(
          yield* executeQuerySelection({
            db: inherited,
            ...resolveModels(directoryUsers),
            selection: query.findMany(teamInvitationV1),
          }),
        ).toEqual([
          {
            aggregateId: 'red',
            resource: {
              ...invitation,
              status: 'revoked',
              updatedAt: new Date(120),
            },
          },
        ]);
        expect(
          inherited.select().from(membershipV1.drizzleSchema).all(),
        ).toEqual([]);
      }).pipe(
        Effect.provideService(ServiceVersionChains, {
          getRepo: () => Effect.die('Unexpected compacted history read'),
        }),
        Effect.provide(Layer.effectContext(managedRuntime.contextEffect)),
      ),
  );

  it.effect(
    'applies an add and removal in one batch as two visible Users commits',
    () =>
      Effect.gen(function* () {
        const db = yield* openHarnessDb(serviceChainDbConfig);
        const users = yield* openUsers;
        const [binding] = getAggregateSelectionSubscriptions(
          registered,
          source,
        );
        assert.isDefined(binding);
        const visible: unknown[] = [];
        const { executeCommandOutbox, applied } = selectionExecution({
          db,
          repo: users,
          key,
          serviceRelease: directoryUsers,
          managedRuntime,
          afterApply: executeQuerySelection({
            db: users,
            ...resolveModels(directoryUsers),
            selection: query.findMany(teamInvitationV1),
          }).pipe(Effect.map(offers => void visible.push(offers))),
        });
        const request = {
          db,
          key,
          registered,
          commitWithRecovery: identity,
          executeCommandOutbox,
        };
        yield* evaluateAggregateSelectionBatch({
          ...request,
          delivery: {
            source,
            binding,
            inputs: [
              {
                _tag: 'Initial',
                previousEndCommandId: null,
                sourceIndex: 0,
                changes: { upserted: [], deleted: [] },
              },
            ],
          },
        });
        const delivery = {
          source,
          binding,
          inputs: [
            {
              _tag: 'Delta',
              previousSourceIndex: 0,
              sourceIndex: 7,
              changes: { upserted: [invitation], deleted: [] },
            },
            {
              _tag: 'Delta',
              previousSourceIndex: 7,
              sourceIndex: 9,
              changes: {
                upserted: [],
                deleted: [
                  { modelName: invitation.modelName, id: invitation.id },
                ],
              },
            },
          ],
        } as const;
        const assignments = yield* evaluateAggregateSelectionBatch({
          ...request,
          delivery,
        });
        expect(assignments).toMatchObject([
          {
            sourceIndex: 7,
            destinationIndex: 2,
            id: applied[1]!.id,
          },
          {
            sourceIndex: 9,
            destinationIndex: 3,
            id: applied[2]!.id,
          },
        ]);
        expect(applied[1]!.id).not.toBe(applied[2]!.id);

        // The sender can lose the entire reply after both applications commit.
        expect(
          yield* admitAggregateSelectionBatch({ ...request, delivery }),
        ).toEqual(assignments);
        expect(visible).toEqual([
          [],
          [{ aggregateId: 'red', resource: invitation }],
          [],
        ]);
        expect(applied).toHaveLength(3);
      }).pipe(
        Effect.provideService(ServiceVersionChains, {
          getRepo: () => Effect.die('Unexpected compacted history read'),
        }),
      ),
  );

  it.effect(
    'commits the Users hook deadline and checkpoint from replayed Team timestamps',
    () =>
      Effect.gen(function* () {
        const remind = makeContract({
          definition: defineServiceContract('remind'),
          payload: { invitationId: modelId({ model: teamInvitation }) },
          version: 1,
          operations: { observe: invitationObservationV1.operations.create },
          program: ({ payload, operations }) =>
            operations.observe({
              resourceId: prefixId(
                invitationObservationV1,
                payload.invitationId,
              ),
              attributes: {
                invitationId: payload.invitationId,
                status: 'reminded',
              },
            }),
        });
        const reminderUsers = makeService({
          definition: directoryUsers.definition,
          version: directoryUsers.version,
          models: directoryUsers.models,
          actors: directoryUsers.actors,
          subscriptions: directoryUsers.subscriptions,
          scheduledContracts: { remind },
          onEvaluatedCommand: ({ command, db, scheduleCommand }) =>
            Effect.gen(function* () {
              if (command.origin !== 'subscription') return;
              const selection = yield* db.findFirst(teamInvitationV1, {
                where: whereSource(teamInvitationV1, {
                  aggregateId: source.aggregateId,
                  id: 'inv_bob',
                }),
              });
              if (!selection) return;
              const row = selection.resource;
              yield* scheduleCommand(remind, {
                key: `remind/${row.id}`,
                at: row.createdAt.getTime() + row.updatedAt.getTime(),
                payload: { invitationId: row.id },
              });
            }),
        });
        const registered = makeSystemSpec({
          system: makeSystem({
            ...system,
            services: {
              users: { scheduleDispatcher: 1, releases: { 1: reminderUsers } },
            },
          }),
        });
        const db = yield* openHarnessDb(serviceChainDbConfig);
        const repo = yield* openUsers;
        const [binding] = getAggregateSelectionSubscriptions(
          registered,
          source,
        );
        assert.isDefined(binding);
        const { executeCommandOutbox, applied } = selectionExecution({
          db,
          repo,
          key,
          serviceRelease: reminderUsers,
          managedRuntime,
        });
        const offer = {
          ...invitation,
          createdAt: new Date(10),
          updatedAt: new Date(20),
        };
        const { commandSchedules, materializationHead } =
          serviceVersionRepoDbConfig.schema;
        for (const [input, dueAt] of [
          [
            {
              _tag: 'Initial',
              previousEndCommandId: null,
              sourceIndex: 1,
              changes: { upserted: [offer], deleted: [] },
            },
            30,
          ],
          [
            {
              _tag: 'Delta',
              previousSourceIndex: 1,
              sourceIndex: 2,
              changes: {
                upserted: [{ ...offer, updatedAt: new Date(40) }],
                deleted: [],
              },
            },
            50,
          ],
        ] as const) {
          yield* evaluateAggregateSelectionBatch({
            db,
            key,
            registered,
            executeCommandOutbox,
            commitWithRecovery: identity,
            delivery: { source, binding, inputs: [input] },
          });
          const evaluated = applied.at(-1);
          expect(evaluated).toMatchObject({ serviceIndex: input.sourceIndex });
          expect(repo.select().from(commandSchedules).all()).toMatchObject([
            {
              key: 'remind/inv_bob',
              sourceIndex: input.sourceIndex,
              dueAt,
            },
          ]);
          expect(repo.select().from(materializationHead).get()).toMatchObject({
            serviceIndex: input.sourceIndex,
            dispositionChainHash: evaluated?.dispositionChainHash,
          });
        }
      }).pipe(
        Effect.provideService(ServiceVersionChains, {
          getRepo: () => Effect.die('Unexpected compacted history read'),
        }),
      ),
  );

  it.effect('rolls back the whole selection if a later insert conflicts', () =>
    Effect.gen(function* () {
      const db = yield* openHarnessDb(serviceChainDbConfig);
      const [binding] = getAggregateSelectionSubscriptions(registered, source);
      assert.isDefined(binding);
      yield* admitAggregateSelection({
        db,
        key,
        registered,
        commitWithRecovery: identity,
        delivery: {
          source,
          binding,
          input: {
            _tag: 'Initial',
            previousEndCommandId: null,
            sourceIndex: 7,
            changes: {
              upserted: [invitation, member],
              deleted: [],
            },
          },
        },
      });
      const admitted = db
        .select()
        .from(serviceChainDbConfig.schema.commands)
        .get();
      assert.isDefined(admitted);

      // An update from a different publisher release consumes its position
      // even when the application's own services cannot start.
      const privateRow = readServiceCommandOccurrence(admitted, key);
      assert(privateRow.origin === 'subscription');
      const independent = yield* openUsers;
      const ignored = yield* materializeCommandTx(independent, {
        key: { ...key, serviceVersion: 2 },
        serviceRelease: upgradeService({
          branchFrom: directoryUsers,
          version: 2,
          layer: Layer.effectDiscard(
            Effect.die('Authored Layer acquired for subscription'),
          ),
        }),
        mode: 'replay',
        retainedCommand: null,
        commitWithRecovery: identity,
        row: { ...privateRow, publisherVersion: 1 },
      });
      expect(ignored).toMatchObject({
        serviceIndex: 1,
        operations: [],
        outcome: { _tag: 'Success' },
      });
      expect(
        independent
          .select()
          .from(serviceVersionRepoDbConfig.schema.materializationHead)
          .get(),
      ).toMatchObject({ serviceIndex: 1 });

      const users = yield* openUsers;
      users.run(sql`CREATE TRIGGER refuse_membership_after_invitation BEFORE INSERT ON membership
        WHEN EXISTS (SELECT 1 FROM teamInvitation)
        BEGIN SELECT RAISE(ABORT, 'UNIQUE constraint failed: membership.id'); END`);
      const result = yield* materializeCommandTx(users, {
        key: current,
        serviceRelease: directoryUsers,
        mode: 'replay',
        retainedCommand: null,
        commitWithRecovery: identity,
        row: readServiceCommandOccurrence(admitted, key),
      }).pipe(Effect.exit);
      expect(Exit.findErrorOption(result)).toMatchObject({
        value: {
          code: 'operation-unique-conflict',
          extra: { modelName: 'membership', operationName: 'create' },
        },
      });
      const { materializationHead, serviceVersionChainOutbox } =
        serviceVersionRepoDbConfig.schema;
      expect(users.select().from(materializationHead).get()).toBeUndefined();
      expect(users.select().from(serviceVersionChainOutbox).all()).toEqual([]);
      expect(users.select().from(membershipV1.drizzleSchema).all()).toEqual([]);
      expect(users.select().from(teamInvitationV1.drizzleSchema).all()).toEqual(
        [],
      );
    }).pipe(
      Effect.provideService(ServiceVersionChains, {
        getRepo: () => Effect.die('Unexpected compacted history read'),
      }),
      Effect.provide(Layer.effectContext(managedRuntime.contextEffect)),
    ),
  );
});
