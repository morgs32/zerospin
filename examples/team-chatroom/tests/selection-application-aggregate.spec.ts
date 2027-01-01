import { assert, describe, expect, it } from '@effect/vitest';
import { authorizeActor } from '@zerospin/core/actor/authorizeActor';
import type { IAnyAggregateRelease } from '@zerospin/core/aggregate/types';
import { makeAggregateSessionLock } from '@zerospin/core/aggregateSession/make/makeAggregateSessionLock';
import { makeResourceDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import type { IAnyModels } from '@zerospin/core/models/types';
import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import {
  getServiceSelectionBindings,
  getServiceSelectionSubscriptions,
} from '@zerospin/core/system/selectionSubscriptions';
import { openHarnessDb } from '@zerospin/core/testing/systemHarness/openHarnessDb';
import {
  makeSystem,
  makeSystemSpec,
  upgradeAggregate,
} from '@zerospin/sdk/server';
import {
  admitDirectAggregateCommandTx,
  aggregateChainDbConfig,
  aggregateVersionRepoDbConfig,
  materializeCommandTx,
  readAdmittedAggregateCommand,
  recordOriginalCommandOutcomeTx,
} from '@zerospin/system-worker/nativeAggregateSystem';
import { AggregateVersionChains } from '@zerospin/system-worker/repoServices/AggregateVersionChains';
import { eq, sql } from 'drizzle-orm';
import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Fiber from 'effect/Fiber';
import { identity } from 'effect/Function';
import * as Layer from 'effect/Layer';
import { afterAll, vi } from 'vitest';

/* oxlint-disable eslint/no-restricted-imports -- Drive AggregateChain and AggregateVersionRepo with the same admitted command. */
import {
  authorizeAggregateSession,
  decodeAggregateSession,
} from '../../../packages/owner-release-worker/src/AggregateVersionRepo/authorizeAggregateSession/authorizeAggregateSession.ts';
import { admitServiceSelection } from '../../../packages/system-worker/src/AggregateChain/admitServiceSelection.ts';
import { readReplayPage } from '../../../packages/system-worker/src/AggregateChain/readReplayPage.ts';
import { resolveAggregateProjectionView } from '../../../packages/system-worker/src/aggregateProjection/resolveAggregateProjectionView.ts';
import { readSelectionAssignments } from '../../../packages/system-worker/src/commandOperations/selectionAssignments.ts';
import { serviceSelectionWhere } from '../../../packages/system-worker/src/makeSelectionFanoutQueue/selectionBindingColumns.ts';
import { membershipV1 } from '../src/zerospin/models/membershipV1.ts';
import { messageV1 } from '../src/zerospin/models/messageV1.ts';
/* oxlint-enable eslint/no-restricted-imports */

import { exposed as profile } from './selection/exposedProfileV1.ts';
import { makeOrganizationComposer } from './selection/organizationComposer.ts';
import { organizationSession } from './selection/organizationSession.ts';
import { organization } from './selection/organizationV1.ts';
import { rebuiltOrganizationV2 } from './selection/rebuiltOrganizationV2.ts';
import { rebuiltOrganizationV3 } from './selection/rebuiltOrganizationV3.ts';
import { profileSystem } from './selectionFixtures.ts';

vi.mock('cloudflare:workers', () => ({ env: {} }));

const system = makeSystem({
  name: profileSystem.name,
  services: profileSystem.services,
  aggregates: {
    organization: {
      releases: {
        1: organization,
        2: rebuiltOrganizationV2,
        3: rebuiltOrganizationV3,
      },
    },
  },
});
const { managedRuntime } = makeConfig({ system });
afterAll(() => managedRuntime.dispose());

const key = {
  systemId: system.name,
  aggregateName: 'organization',
  aggregateId: 'acme',
};
const registered = makeSystemSpec({ system });
const address = { ...key, aggregateVersion: 1 };
const source = {
  systemId: key.systemId,
  serviceName: 'users',
  serviceVersion: 1,
};
const { commandProgress, commands } = aggregateChainDbConfig.schema;
function openRelease(release: IAnyAggregateRelease) {
  const models: IAnyModels = release.models;
  return openHarnessDb(
    makeResourceDbConfig({
      ...release,
      models,
      otherTables: aggregateVersionRepoDbConfig.tables,
    }),
  );
}

const open = openRelease(organization);
const { materializationHead } = aggregateVersionRepoDbConfig.schema;
function openAtCheckpoint(
  release: IAnyAggregateRelease,
  aggregateIndex: number,
) {
  return Effect.gen(function* () {
    const db = yield* openRelease(release);
    db.insert(materializationHead)
      .values({
        singletonId: 1,
        aggregateIndex,
        dispositionChainHash: 'a'.repeat(64),
      })
      .run();
    db.insert(membershipV1.drizzleSchema)
      .values(
        yield* membershipV1.table.encodeRow({
          id: 'mem_jo',
          userId: 'jo',
          createdAt: new Date(0),
          updatedAt: new Date(0),
        }),
      )
      .run();
    return db;
  });
}

function readMessages(db: Effect.Success<typeof open>) {
  return db
    .select()
    .from(messageV1.drizzleSchema)
    .orderBy(messageV1.drizzleSchema.id)
    .all();
}

function readProfiles(db: Effect.Success<typeof open>) {
  return db
    .select()
    .from(profile.drizzleSchema)
    .orderBy(profile.drizzleSchema.id)
    .all();
}

const readConversation = Effect.fn('test.readConversation')(function* (props: {
  db: Effect.Success<typeof open>;
  userId: string;
}) {
  const { db, userId } = props;
  const identity = { userId };
  const session = yield* decodeAggregateSession({
    ...address,
    request: {
      sessionName: organizationSession.sessionName,
      aggregateSessionLock: makeAggregateSessionLock(organizationSession),
      claims: {
        aggregateId: key.aggregateId,
        identity,
        claims: {},
        projection: {},
        identityBindings: {},
      },
    },
  });
  yield* authorizeAggregateSession({ db, session, systemId: key.systemId });
  const read = yield* resolveAggregateProjectionView({
    key: { ...address, identity, actorName: 'member', actorVersion: 1 },
    aggregateRelease: organization,
  });
  return yield* read(db);
});

const openHistory = Effect.fn('openHistory')(function* (index: number) {
  const chain = yield* openHarnessDb(aggregateChainDbConfig);
  const [binding] = getServiceSelectionSubscriptions(registered, address);
  assert.isDefined(binding);
  chain
    .insert(commandProgress)
    .values({
      singleton: 1,
      aggregateName: key.aggregateName,
      admittedThroughIndex: index,
      lastUuidV7: null,
      finalizedThroughIndex: index,
      compactedThroughIndex: index,
    })
    .run();
  return {
    chain,
    binding,
    admission: { db: chain, key, registered, commitWithRecovery: identity },
  };
});

describe('Organization profile history', () => {
  // 1. Hold the original start and recover its assignment after a lost reply.
  // 2. Check predecessors across the end and restart at the same position.
  // 3. Release the delayed requests and check that retries preserve their assignments.
  // 4. Refuse a conflicting end and verify readiness through the successor delta.
  it.effect(
    'keeps exact retry assignments across a same-position end and restart',
    () =>
      Effect.gen(function* () {
        const { chain: db, binding, admission: base } = yield* openHistory(0);
        const armRecovery = vi.fn();
        const commitWithRecovery = <A, E, R>(
          transaction: Effect.Effect<A, E, R>,
        ) => {
          armRecovery();
          return transaction;
        };
        const admission = { ...base, commitWithRecovery };
        const delivery = { source, binding };
        const initial = {
          _tag: 'Initial',
          sourceIndex: 5,
          previousEndCommandId: null,
          changes: { upserted: [], deleted: [] },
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
            admitServiceSelection({
              ...admission,
              delivery: { ...delivery, input: initial },
            }),
          ),
          Effect.forkScoped,
        );
        yield* Deferred.await(initialEntered);
        // Drop the committed reply, then retry the original input.
        yield* admitServiceSelection({
          ...admission,
          delivery: { ...delivery, input: initial },
        });
        const first = yield* admitServiceSelection({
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
          admitServiceSelection({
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
            admitServiceSelection({
              ...admission,
              delivery: { ...delivery, input: end },
            }),
          ),
          Effect.forkScoped,
        );
        yield* Deferred.await(endEntered);
        yield* admitServiceSelection({
          ...admission,
          delivery: { ...delivery, input: end },
        });
        const stopped = yield* admitServiceSelection({
          ...admission,
          delivery: { ...delivery, input: end },
        });
        expect(
          readSelectionAssignments({
            db,
            binding,
            through: 5,
            streamWhere: serviceSelectionWhere,
          }),
        ).toEqual([]);
        const staleStart = yield* Effect.exit(
          admitServiceSelection({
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
        const resumed = yield* admitServiceSelection({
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
          yield* admitServiceSelection({
            ...admission,
            delivery: { ...delivery, input: successor },
          }),
        ).toEqual(resumed);
        expect(armRecovery.mock.calls).toHaveLength(beforeRetries);

        // 4 — A conflicting retry cannot close the successor or change its readiness.
        const conflictingEnd = yield* Effect.exit(
          admitServiceSelection({
            ...admission,
            delivery: { ...delivery, input: { ...end, sourceIndex: 6 } },
          }),
        );
        expect(conflictingEnd).toMatchObject({
          _tag: 'Failure',
          cause: { reasons: [{ error: { code: 'selection-end-conflict' } }] },
        });
        const delta = yield* admitServiceSelection({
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
        const { commands } = aggregateChainDbConfig.schema;
        const history = db
          .select()
          .from(commands)
          .orderBy(commands.aggregateIndex)
          .all()
          .map(row => readAdmittedAggregateCommand(row, key));
        expect(history.map(command => command.id)).toEqual([
          first.id,
          stopped.id,
          resumed.id,
          delta.id,
        ]);
        expect(history[1]).toMatchObject({ commandName: 'endSubscription' });
        expect(history[2]?.payload).toEqual({
          subscription: binding.namespace,
          rows: [],
        });
        expect(history[1]?.payload).toEqual({
          subscription: binding.namespace,
        });
        expect(
          readSelectionAssignments({
            db,
            binding,
            through: 5,
            streamWhere: serviceSelectionWhere,
          }),
        ).toEqual([{ id: resumed.id, sourceIndex: 5, destinationIndex: 3 }]);
        expect(
          readSelectionAssignments({
            db,
            binding,
            through: 7,
            streamWhere: serviceSelectionWhere,
          }),
        ).toEqual([
          { id: resumed.id, sourceIndex: 5, destinationIndex: 3 },
          { id: delta.id, sourceIndex: 7, destinationIndex: 4 },
        ]);
      }).pipe(
        Effect.provide(Layer.effectContext(managedRuntime.contextEffect)),
      ),
  );

  it.effect(
    'keeps the checkpoint before a required update that cannot apply',
    () =>
      Effect.gen(function* () {
        const { chain, binding, admission } = yield* openHistory(0);
        const jo = {
          modelName: 'profile',
          version: 1,
          id: 'pro_jo',
          username: '@jo',
          createdAt: new Date(0),
          updatedAt: new Date(0),
        };
        yield* admitServiceSelection({
          ...admission,
          delivery: {
            source,
            binding,
            input: {
              _tag: 'Initial',
              previousEndCommandId: null,
              sourceIndex: 7,
              changes: { upserted: [jo], deleted: [] },
            },
          },
        });
        const admitted = chain.select().from(commands).get();
        assert.isDefined(admitted);

        // An update from a different publisher release consumes its position
        // even when the application's own services cannot start.
        const privateRow = readAdmittedAggregateCommand(admitted, key);
        assert(privateRow.origin === 'subscription');
        const independent = yield* open;
        const ignored = yield* materializeCommandTx(independent, {
          key: { ...key, aggregateVersion: 2 },
          aggregateRelease: upgradeAggregate({
            branchFrom: organization,
            version: 2,
            layer: Layer.effectDiscard(
              Effect.die('Authored Layer acquired for subscription'),
            ),
          }),
          mode: 'replay',
          retainedCommand: null,
          commitWithRecovery: identity,
          row: { ...privateRow, publisherVersion: 2 },
        });
        expect(ignored).toMatchObject({
          aggregateIndex: 1,
          operations: [],
          outcome: { _tag: 'Success' },
        });
        expect(
          independent
            .select()
            .from(aggregateVersionRepoDbConfig.schema.materializationHead)
            .get(),
        ).toMatchObject({ aggregateIndex: 1 });

        const db = yield* open;
        db.run(sql`CREATE TRIGGER refuse_profile BEFORE INSERT ON profile
          BEGIN SELECT RAISE(ABORT, 'UNIQUE constraint failed: profile.id'); END`);
        const exit = yield* materializeCommandTx(db, {
          key: address,
          aggregateRelease: organization,
          mode: 'replay',
          retainedCommand: null,
          commitWithRecovery: identity,
          row: readAdmittedAggregateCommand(admitted, key),
        }).pipe(Effect.exit);
        expect(Exit.findErrorOption(exit)).toMatchObject({
          value: { code: 'operation-unique-conflict' },
        });
        const { materializationHead, aggregateVersionChainOutbox } =
          aggregateVersionRepoDbConfig.schema;
        expect(db.select().from(materializationHead).get()).toBeUndefined();
        expect(db.select().from(aggregateVersionChainOutbox).all()).toEqual([]);
        expect(db.select().from(profile.drizzleSchema).all()).toEqual([]);
      }).pipe(
        Effect.provide(Layer.effectContext(managedRuntime.contextEffect)),
      ),
  );

  // 1. Admit an empty snapshot, then send before and after Jo’s profile arrives.
  // 2. Compare V2 and V3 replay and restore the original prefix.
  // 3. Verify the nonmember read and send refusals at the original position.
  // 4. End the subscription, process the send in the gap, and start from a fresh snapshot.
  // 5. Compare rebuilt and restored messages and confirm the original gap outcome.
  it.effect(
    'keeps Jo’s draft until a fresh authorized send and independently replays the same Chain history',
    () =>
      Effect.gen(function* () {
        // 1 — Start from Acme 39 and keep both of Jo’s send attempts visible.
        const { chain, binding, admission } = yield* openHistory(39);
        const original = yield* openAtCheckpoint(organization, 39);
        const addressV3 = { ...key, aggregateVersion: 3 };
        const claims = { identity: { userId: 'jo' }, claims: {} };
        const readAggregateApi = () => Effect.die('Unexpected remote read');
        const policy = {
          db: original,
          release: organization,
          actor: organization.actors.member,
          aggregateId: key.aggregateId,
          readAggregateApi,
        };
        const composer = makeOrganizationComposer();
        composer.edit('Hello');
        const start = yield* admitServiceSelection({
          ...admission,
          delivery: {
            source,
            binding,
            input: {
              _tag: 'Initial',
              previousEndCommandId: null,
              sourceIndex: 0,
              changes: { upserted: [], deleted: [] },
            },
          },
        });
        expect(start.destinationIndex).toBe(40);
        const firstPage = yield* readReplayPage(chain, { afterIndex: 39 }, key);
        const initial = firstPage.rows[0]!.row;
        const initialEvaluation = yield* materializeCommandTx(original, {
          key: address,
          aggregateRelease: organization,
          mode: 'replay',
          retainedCommand: null,
          commitWithRecovery: identity,
          row: initial,
        });
        expect(initialEvaluation).toMatchObject({
          commandName: 'startSubscription',
          aggregateIndex: 40,
          publisherVersion: 1,
          outcome: { _tag: 'Success' },
          operations: [],
        });
        expect(readProfiles(original)).toEqual([]);
        const evaluations = [initialEvaluation!];
        const sends = [];

        for (const { sourceIndex, previousSourceIndex, userId, messageId } of [
          {
            sourceIndex: 4,
            previousSourceIndex: 0,
            userId: 'alice',
            messageId: 'msg_first',
          },
          {
            sourceIndex: 5,
            previousSourceIndex: 4,
            userId: 'jo',
            messageId: 'msg_second',
          },
        ]) {
          // Alice's profile arrives first. Only Jo's own profile can let her send.
          const delta = yield* admitServiceSelection({
            ...admission,
            delivery: {
              source,
              binding,
              input: {
                _tag: 'Delta',
                sourceIndex,
                previousSourceIndex,
                changes: {
                  upserted: [
                    {
                      modelName: 'profile',
                      version: 1,
                      id: `pro_${userId}`,
                      username: `@${userId}`,
                      createdAt: new Date(10),
                      updatedAt: new Date(20),
                    },
                  ],
                  deleted: [],
                },
              },
            },
          });
          const deltaPage = yield* readReplayPage(
            chain,
            { afterIndex: delta.destinationIndex - 1 },
            key,
          );
          const applied = yield* materializeCommandTx(original, {
            key: address,
            aggregateRelease: organization,
            mode: 'replay',
            retainedCommand: null,
            commitWithRecovery: identity,
            row: deltaPage.rows[0]!.row,
          });
          assert.isDefined(applied);
          expect(applied.outcome._tag).toBe('Success');
          evaluations.push(applied);

          const send = yield* admitDirectAggregateCommandTx(chain, {
            key,
            systemSpec: registered,
            command: {
              aggregateName: key.aggregateName,
              aggregateId: key.aggregateId,
              aggregateVersion: 1,
              origin: 'direct',
              actorName: 'member',
              actorVersion: 1,
              claims,
              commandName: 'sendMessage',
              contractVersion: 1,
              payload: JSON.stringify({
                messageId,
                senderUserId: claims.identity.userId,
                body: composer.draft,
              }),
            },
          });
          sends.push(send);
          const stored = chain
            .select()
            .from(commands)
            .where(eq(commands.aggregateIndex, send.aggregateIndex))
            .get()!;
          const admitted = readAdmittedAggregateCommand(stored, key);
          assert(admitted.origin === 'direct');
          const evaluated = yield* materializeCommandTx(original, {
            key: address,
            aggregateRelease: organization,
            mode: 'original',
            commitWithRecovery: identity,
            row: {
              ...admitted,
              actorAccess: yield* authorizeActor({ ...policy, facts: claims }),
            },
          });
          assert.isDefined(evaluated);
          recordOriginalCommandOutcomeTx(
            chain,
            [send.aggregateIndex],
            [evaluated],
            key,
          );
          evaluations.push(evaluated);
          composer.settle(evaluated.outcome);
          if (userId === 'alice') {
            expect(evaluated).toMatchObject({
              aggregateIndex: 42,
              actorAccess: { _tag: 'Authorized' },
              outcome: {
                _tag: 'Failure',
                failure: {
                  code: 'username-required',
                  message:
                    'Your username isn’t available in this organization yet.',
                },
              },
              operations: [],
            });
            expect(readMessages(original)).toEqual([]);
            expect(composer.draft).toBe('Hello');
            expect(composer.feedback).toBe(
              'Your profile is still syncing. Try sending again shortly.',
            );
            expect(
              yield* readConversation({ db: original, userId: 'jo' }),
            ).toMatchObject([
              { modelName: 'profile', id: 'pro_alice', username: '@alice' },
            ]);
          } else {
            expect(evaluated).toMatchObject({
              aggregateIndex: 44,
              actorAccess: { _tag: 'Authorized' },
              outcome: { _tag: 'Success' },
            });
            expect(composer.draft).toBe('');
            expect(composer.feedback).toBe('');
          }
        }

        expect(sends[0]!.id).not.toBe(sends[1]!.id);
        const messages = [
          {
            id: 'msg_second',
            senderUserId: 'jo',
            body: 'Hello',
            createdAt: expect.anything(),
            updatedAt: expect.anything(),
          },
        ];
        expect(readMessages(original)).toEqual(messages);

        // 2 — Replay the same prefix under each release’s declared subscriptions.
        const retained = yield* readReplayPage(chain, { afterIndex: 39 }, key);
        expect(retained.rows.map(({ index }) => index)).toEqual([
          40, 41, 42, 43, 44,
        ]);
        expect(retained.rows.map(({ row }) => row.commandName)).toEqual([
          'startSubscription',
          'applySubscriptionDelta',
          'sendMessage',
          'applySubscriptionDelta',
          'sendMessage',
        ]);
        expect(
          retained.rows
            .filter(({ row }) => row.origin === 'direct')
            .map(({ row }) => row),
        ).toMatchObject(
          sends.map((send, index) => ({
            ...send,
            actorAccess: { _tag: 'Authorized' },
            outcome: evaluations[index === 0 ? 2 : 4]!.outcome,
          })),
        );

        const gap = yield* openAtCheckpoint(rebuiltOrganizationV2, 39);
        const rebuilt = yield* openAtCheckpoint(rebuiltOrganizationV3, 39);
        const restored = yield* openAtCheckpoint(organization, 39);
        for (const { row, index } of retained.rows) {
          const skipped = yield* materializeCommandTx(gap, {
            key: { ...key, aggregateVersion: 2 },
            aggregateRelease: rebuiltOrganizationV2,
            mode: 'replay',
            commitWithRecovery: identity,
            row,
            retainedCommand: null,
          });
          expect(skipped).toMatchObject({
            aggregateIndex: index,
            operations: [],
          });
          if (row.origin === 'subscription') {
            expect(skipped?.outcome._tag).toBe('Success');
          }
          const evaluated = yield* materializeCommandTx(rebuilt, {
            key: addressV3,
            aggregateRelease: rebuiltOrganizationV3,
            mode: 'replay',
            commitWithRecovery: identity,
            row,
            retainedCommand: null,
          });
          const originalEvaluation = evaluations[index - 40]!;
          expect(evaluated).toEqual(originalEvaluation);
          yield* materializeCommandTx(restored, {
            key: address,
            aggregateRelease: organization,
            mode: 'replay',
            commitWithRecovery: identity,
            row,
            retainedCommand: originalEvaluation,
          });
          for (const db of [rebuilt, restored]) {
            const profiles = readProfiles(db);
            expect(profiles).toMatchObject([
              ...(index >= 41 ? [{ id: 'pro_alice', username: '@alice' }] : []),
              ...(index >= 43 ? [{ id: 'pro_jo', username: '@jo' }] : []),
            ]);
            for (const profileRow of profiles) {
              expect(yield* profile.table.decodeRow(profileRow)).toMatchObject({
                createdAt: new Date(10),
                updatedAt: new Date(20),
              });
            }
            expect(readMessages(db)).toEqual(index < 44 ? [] : messages);
          }
        }

        expect(readMessages(gap)).toEqual([]);
        expect(gap.select().from(materializationHead).get()).toMatchObject({
          aggregateIndex: 44,
        });
        expect(yield* readReplayPage(chain, { afterIndex: 39 }, key)).toEqual(
          retained,
        );
        expect(
          chain
            .select()
            .from(aggregateChainDbConfig.schema.selectionAssignments)
            .all(),
        ).toHaveLength(3);

        // 3 — Check membership independently of Alice’s selected username.
        // A nonmember cannot read that profile or create a message.
        const refusedRead = yield* readConversation({
          db: original,
          userId: 'alice',
        }).pipe(Effect.exit);
        expect(Exit.findErrorOption(refusedRead)).toMatchObject({
          value: { code: 'session-access-revoked' },
        });
        const alice = { identity: { userId: 'alice' }, claims: {} };
        const outsider = yield* admitDirectAggregateCommandTx(chain, {
          key,
          systemSpec: registered,
          command: {
            aggregateName: key.aggregateName,
            aggregateId: key.aggregateId,
            aggregateVersion: 1,
            origin: 'direct',
            actorName: 'member',
            actorVersion: 1,
            claims: alice,
            commandName: 'sendMessage',
            contractVersion: 1,
            payload: JSON.stringify({
              messageId: 'msg_outsider',
              senderUserId: 'alice',
              body: 'Outsider message',
            }),
          },
        });
        const outsiderRow = readAdmittedAggregateCommand(
          chain
            .select()
            .from(commands)
            .where(eq(commands.aggregateIndex, outsider.aggregateIndex))
            .get()!,
          key,
        );
        assert(outsiderRow.origin === 'direct');
        const refusedSend = yield* materializeCommandTx(original, {
          key: address,
          aggregateRelease: organization,
          mode: 'original',
          commitWithRecovery: identity,
          row: {
            ...outsiderRow,
            actorAccess: yield* authorizeActor({ ...policy, facts: alice }),
          },
        });
        expect(refusedSend).toMatchObject({
          aggregateIndex: 45,
          actorAccess: { _tag: 'ActorAccessDenied' },
          outcome: {
            _tag: 'Failure',
            failure: { code: 'actor-access-denied' },
          },
          operations: [],
        });
        assert.isDefined(refusedSend);
        recordOriginalCommandOutcomeTx(chain, [45], [refusedSend], key);
        expect(readMessages(original)).toEqual(messages);
        expect(
          yield* readReplayPage(chain, { afterIndex: 39, maxIndex: 44 }, key),
        ).toMatchObject({
          rows: retained.rows,
          lastIndex: 45,
        });
        const addressV2 = { ...key, aggregateVersion: 2 };
        const deniedPage = yield* readReplayPage(
          chain,
          { afterIndex: 44 },
          key,
        );
        const deniedRow = deniedPage.rows[0]!.row;
        for (const [db, release, receivingAddress] of [
          [gap, rebuiltOrganizationV2, addressV2],
          [rebuilt, rebuiltOrganizationV3, addressV3],
          [restored, rebuiltOrganizationV3, addressV3],
        ] as const) {
          yield* materializeCommandTx(db, {
            key: receivingAddress,
            aggregateRelease: release,
            mode: 'replay',
            commitWithRecovery: identity,
            row: deniedRow,
            retainedCommand: null,
          });
        }

        // 4 — Keep the history contiguous through end at 60, send at 70, and start at 80.
        const [successorBinding] = getServiceSelectionBindings(
          registered,
          addressV3,
        );
        assert.isDefined(successorBinding);
        let endCommandId: typeof start.id | undefined;
        let gapCommandId: string | undefined;
        let retainedGapSend: typeof deniedRow | undefined;
        // The retained prefix stays contiguous while V2 handles ordinary
        // application calls during retirement and before V3's first live send.
        for (let index = 46; index <= 81; index++) {
          if (index === 60) {
            const ended = yield* admitServiceSelection({
              ...admission,
              delivery: {
                source,
                binding,
                input: {
                  _tag: 'End',
                  sourceIndex: 5,
                  startCommandId: start.id,
                },
              },
            });
            expect(ended.destinationIndex).toBe(60);
            endCommandId = ended.id;
          } else if (index === 80) {
            assert.isDefined(endCommandId);
            const fresh = yield* admitServiceSelection({
              ...admission,
              delivery: {
                source,
                binding: successorBinding,
                input: {
                  _tag: 'Initial',
                  sourceIndex: 6,
                  previousEndCommandId: endCommandId,
                  changes: {
                    upserted: [
                      {
                        modelName: 'profile',
                        version: 1,
                        id: 'pro_jo',
                        username: '@jo-new',
                        createdAt: new Date(10),
                        updatedAt: new Date(30),
                      },
                    ],
                    deleted: [],
                  },
                },
              },
            });
            expect(fresh.destinationIndex).toBe(80);
            expect(fresh.id).not.toBe(start.id);
            expect(fresh.id).not.toBe(endCommandId);
          } else {
            const freshSend = index === 81;
            const release = freshSend
              ? rebuiltOrganizationV3
              : rebuiltOrganizationV2;
            const actor = release.actors.gapMember;
            assert.isDefined(actor);
            const db = freshSend ? rebuilt : gap;
            const receivingAddress = freshSend ? addressV3 : addressV2;
            const sendsMessage = index === 70 || freshSend;
            const command = yield* admitDirectAggregateCommandTx(chain, {
              key,
              systemSpec: registered,
              command: {
                aggregateName: key.aggregateName,
                aggregateId: key.aggregateId,
                aggregateVersion: release.version,
                origin: 'direct',
                actorName: actor.name,
                actorVersion: actor.version,
                claims,
                commandName: sendsMessage
                  ? 'sendDuringGap'
                  : 'refreshMembership',
                contractVersion: freshSend ? 2 : 1,
                payload: JSON.stringify(
                  sendsMessage
                    ? {
                        messageId: freshSend ? 'msg_fresh' : 'msg_gap',
                        senderUserId: 'jo',
                        body: freshSend ? 'Fresh profile' : 'During the gap',
                      }
                    : {},
                ),
              },
            });
            expect(command.aggregateIndex).toBe(index);
            const row = readAdmittedAggregateCommand(
              chain
                .select()
                .from(commands)
                .where(eq(commands.aggregateIndex, index))
                .get()!,
              key,
            );
            assert(row.origin === 'direct');
            const evaluated = yield* materializeCommandTx(db, {
              key: receivingAddress,
              aggregateRelease: release,
              mode: 'original',
              commitWithRecovery: identity,
              row: {
                ...row,
                actorAccess: yield* authorizeActor({
                  ...policy,
                  db,
                  release,
                  actor,
                  facts: claims,
                }),
              },
            });
            assert.isDefined(evaluated);
            expect(evaluated).toMatchObject({
              id: command.id,
              actorAccess: { _tag: 'Authorized' },
              outcome: { _tag: 'Success' },
            });
            recordOriginalCommandOutcomeTx(chain, [index], [evaluated], key);
            if (index === 70) {
              gapCommandId = command.id;
              expect(evaluated.operations).toHaveLength(1);
              expect(readMessages(gap)).toEqual([
                {
                  id: 'msg_gap',
                  senderUserId: 'jo',
                  body: 'During the gap',
                  createdAt: expect.anything(),
                  updatedAt: expect.anything(),
                },
              ]);
            }
            if (freshSend) {
              yield* materializeCommandTx(restored, {
                key: addressV3,
                aggregateRelease: rebuiltOrganizationV3,
                mode: 'replay',
                commitWithRecovery: identity,
                row: (yield* readReplayPage(
                  chain,
                  { afterIndex: index - 1 },
                  key,
                )).rows[0]!.row,
                retainedCommand: evaluated,
              });
              break;
            }
          }

          const page = yield* readReplayPage(
            chain,
            { afterIndex: index - 1 },
            key,
          );
          const entry = page.rows[0];
          assert.isDefined(entry);
          const { row } = entry;
          if (row.origin === 'subscription' && index === 60) {
            expect(row).toMatchObject({
              commandName: 'endSubscription',
              id: endCommandId,
            });
            yield* materializeCommandTx(gap, {
              key: addressV2,
              aggregateRelease: rebuiltOrganizationV2,
              mode: 'replay',
              commitWithRecovery: identity,
              row,
              retainedCommand: null,
            });
          }
          const evaluated = yield* materializeCommandTx(rebuilt, {
            key: addressV3,
            aggregateRelease: rebuiltOrganizationV3,
            mode: 'replay',
            commitWithRecovery: identity,
            row,
            retainedCommand: null,
          });
          assert.isDefined(evaluated);
          yield* materializeCommandTx(restored, {
            key: addressV3,
            aggregateRelease: rebuiltOrganizationV3,
            mode: 'replay',
            commitWithRecovery: identity,
            row,
            retainedCommand: evaluated,
          });
          expect(readMessages(rebuilt)).toEqual(messages);
          expect(readMessages(restored)).toEqual(messages);
          if (index === 59 || index === 60 || index === 70 || index === 80) {
            const selected =
              index === 59
                ? [
                    { id: 'pro_alice', username: '@alice' },
                    { id: 'pro_jo', username: '@jo' },
                  ]
                : index === 80
                  ? [{ id: 'pro_jo', username: '@jo-new' }]
                  : [];
            expect(readProfiles(rebuilt)).toMatchObject(selected);
            expect(readProfiles(restored)).toMatchObject(selected);
          }
          if (index === 70) {
            retainedGapSend = row;
            expect(row).toMatchObject({
              id: gapCommandId,
              aggregateVersion: 2,
              actorName: 'gapMember',
              claims,
              actorAccess: { _tag: 'Authorized' },
              outcome: { _tag: 'Success' },
            });
            expect(evaluated).toMatchObject({
              id: gapCommandId,
              aggregateVersion: 2,
              claims,
              actorAccess: { _tag: 'Authorized' },
              outcome: {
                _tag: 'Failure',
                failure: { code: 'username-required' },
              },
              operations: [],
            });
          }
        }

        // 5 — Verify the final views and the retained command at 70.
        for (const db of [rebuilt, restored]) {
          expect(readMessages(db)).toEqual([
            {
              id: 'msg_fresh',
              senderUserId: 'jo',
              body: 'Fresh profile',
              createdAt: expect.anything(),
              updatedAt: expect.anything(),
            },
            ...messages,
          ]);
        }
        const historyAfterRestart = yield* readReplayPage(
          chain,
          { afterIndex: 69 },
          key,
        );
        assert.isDefined(retainedGapSend);
        expect(historyAfterRestart.rows[0]).toEqual({
          index: 70,
          row: retainedGapSend,
        });
      }).pipe(
        Effect.provideService(AggregateVersionChains, {
          getRepo: () => Effect.die('Unexpected compacted history read'),
        }),
        Effect.provide(Layer.effectContext(managedRuntime.contextEffect)),
      ),
  );
});
