import { describe, expect, it } from '@effect/vitest';
import { makeResourceDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import type { ISelectionInput } from '@zerospin/core/models/selectionInput';
import type { IAnyModels } from '@zerospin/core/models/types';
import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { openHarnessDb } from '@zerospin/core/testing/systemHarness/openHarnessDb';
import { defineService } from '@zerospin/sdk';
import { makeService, makeSystem, makeSystemSpec } from '@zerospin/sdk/server';
import { makeSelectionFanoutQueue } from '@zerospin/system-worker/makeSelectionFanoutQueue/makeSelectionFanoutQueue';
import { eq } from 'drizzle-orm';
import { Deferred, Effect, Exit, Fiber, Layer } from 'effect';
import { identity } from 'effect/Function';
import { afterAll } from 'vitest';

/* oxlint-disable eslint/no-restricted-imports -- Exercise the source transactions using the Team Chatroom release. */
import { aggregateVersionRepoDbConfig } from '../../../packages/system-worker/src/AggregateVersionRepo/aggregateVersionRepoDbConfig.ts';
import { materializeCommandTx } from '../../../packages/system-worker/src/AggregateVersionRepo/materializeCommandTx.ts';
import {
  enrollSelectionTx,
  selectionDbConfig,
} from '../../../packages/system-worker/src/makeSelectionFanoutQueue/selectionStorage.ts';
import { ServiceVersionChains } from '../../../packages/system-worker/src/repoServices/ServiceVersionChains.ts';
import { admitAggregateSelection } from '../../../packages/system-worker/src/ServiceChain/admitAggregateSelection.ts';
import { serviceChainDbConfig } from '../../../packages/system-worker/src/ServiceChain/serviceChainDbConfig.ts';
import { teamInvitationV1 } from '../src/zerospin/models/teamInvitationV1.ts';
import { system } from '../src/zerospin/system.ts';
import { teamV2 } from '../src/zerospin/teamV2.ts';
import { usersV1 } from '../src/zerospin/usersV1.ts';

import { openSelectionAlarms } from './selection/openSelectionAlarms.ts';
import { profileService } from './selection/profileServiceV1.ts';
/* oxlint-enable eslint/no-restricted-imports */

const { managedRuntime } = makeConfig({ system });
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
  actorName: 'invitationDirectory',
  actorVersion: 1,
  namespace: 'teamInvitations',
};
const models: IAnyModels = teamV2.models;
const openTeam = openHarnessDb(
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
  expiresAt: Number.MAX_SAFE_INTEGER,
  respondedByUserId: null,
  responseActionId: null,
  createdAt: new Date(0),
  updatedAt: new Date(0),
} as const;

describe('Whole Actor selection delivery', () => {
  it.effect(
    'delivers the dormant Team’s entire selection and acknowledges the initial position at zero',
    () =>
      Effect.gen(function* () {
        const db = yield* openTeam;
        db.insert(teamInvitationV1.drizzleSchema)
          .values(yield* teamInvitationV1.table.encodeRow(offer))
          .run();
        yield* enrollSelectionTx(db, users);
        const received: ISelectionInput[] = [];
        const queue = makeSelectionFanoutQueue({
          db,
          getRelease: () => teamV2,
          recoveryRegistry: (yield* openSelectionAlarms).recoveryRegistry,
          admit: ({ binding, input }) => {
            expect(binding).toEqual(users);
            received.push(input);
            return Effect.succeed({
              binding,
              id: 'cmd_initial',
              destinationIndex: 1,
              sourceIndex: input.sourceIndex,
            });
          },
        });
        const [id] = queue.due();
        expect(id).toBeDefined();
        yield* queue.deliver(id!);
        expect(received).toMatchObject([
          {
            _tag: 'Initial',
            sourceIndex: 0,
            changes: {
              upserted: [{ id: offer.id, targetUserId: 'bob' }],
              deleted: [],
            },
          },
        ]);
        expect(received[0]!.changes.upserted[0]).not.toHaveProperty(
          'requestedByUserId',
        );
        expect(db.select().from(subscriptions).get()?.acknowledgedIndex).toBe(
          0,
        );
        expect(queue.due()).toEqual([]);
      }),
  );
  it.effect(
    'recovers a late initial admission at 42 after 43 commits and retains 43 until both Chains acknowledge it',
    () =>
      Effect.gen(function* () {
        const db = yield* openTeam;
        db.insert(teamInvitationV1.drizzleSchema)
          .values(yield* teamInvitationV1.table.encodeRow(offer))
          .run();
        const usersChain = yield* openHarnessDb(serviceChainDbConfig);
        const searchChain = yield* openHarnessDb(serviceChainDbConfig);
        const search = makeService({
          definition: defineService({ name: 'search' }),
          version: 1,
          models: {},
          imports: { teamInvitation: usersV1.models.teamInvitation },
        });
        const registered = makeSystemSpec({
          system: makeSystem({
            name: system.name,
            aggregates: system.aggregates,
            services: {
              users: system.services.users,
              search: { releases: { 1: search } },
            },
          }),
        });
        const admitted = yield* Deferred.make<void>();
        const loseReply = yield* Deferred.make<void>();
        const searchOffers: ISelectionInput[] = [];
        const usersOffers: ISelectionInput[] = [];
        const queue = makeSelectionFanoutQueue({
          db,
          getRelease: () => teamV2,
          recoveryRegistry: (yield* openSelectionAlarms).recoveryRegistry,
          admit: delivery =>
            Effect.gen(function* () {
              const { binding, input } = delivery;
              const isSearch = binding.serviceName === 'search';
              (isSearch ? searchOffers : usersOffers).push(input);
              const assignment = yield* admitAggregateSelection({
                db: isSearch ? searchChain : usersChain,
                key: {
                  systemId: source.systemId,
                  serviceName: binding.serviceName,
                },
                registered,
                delivery: { source, ...delivery },
                commitWithRecovery: identity,
              }).pipe(
                Effect.provideService(ServiceVersionChains, {
                  getRepo: () => Effect.die('Unexpected compacted history'),
                }),
              );
              if (isSearch && searchOffers.length === 1) {
                yield* Deferred.succeed(admitted, undefined);
                yield* Deferred.await(loseReply);
                return yield* Effect.fail('lost initial reply');
              }
              if (isSearch && searchOffers.length === 3) {
                return yield* Effect.fail('lost delta reply');
              }
              return assignment;
            }),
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
        yield* enrollSelectionTx(db, users);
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
        yield* enrollSelectionTx(db, { ...users, serviceName: 'search' });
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
            kind: 'actor',
            origin: 'system',
            actorName: 'system',
            actorVersion: 2,
            id: 'cmd_accept',
            aggregateIndex: 43,
            commandName: 'applyInvitationAction',
            contractVersion: 1,
            payload: JSON.stringify({
              invitationId: offer.id,
              actionId: 'iva_accept',
              userId: 'bob',
              action: 'accept',
              verifiedEmail: null,
              observedAt: 0,
            }),
            outcome: null,
          },
        });
        expect(result?.outcome.result._tag).toBe('Success');
        yield* Deferred.succeed(loseReply, undefined);
        expect(Exit.findErrorOption(yield* Fiber.await(first))).toMatchObject({
          value: 'lost initial reply',
        });
        expect(pending()).toEqual([42, 43]);
        yield* queue.deliver(usersId!);
        yield* queue.deliver(usersId!);
        expect(progress()).toEqual([43, null]);
        expect(pending()).toEqual([43]);
        yield* queue.deliver(searchId);
        expect(progress()).toEqual([43, 42]);
        expect(pending()).toEqual([43]);
        const lost = yield* Effect.exit(queue.deliver(searchId));
        expect(Exit.findErrorOption(lost)).toMatchObject({
          value: 'lost delta reply',
        });
        expect(progress()).toEqual([43, 42]);
        expect(pending()).toEqual([43]);
        yield* queue.deliver(searchId);
        expect(progress()).toEqual([43, 43]);
        expect(pending()).toEqual([]);
        expect(queue.due()).toEqual([]);
        expect(searchOffers).toMatchObject([
          {
            _tag: 'Initial',
            sourceIndex: 42,
            changes: { upserted: [{ status: 'pending' }] },
          },
          {
            _tag: 'Initial',
            sourceIndex: 43,
            changes: { upserted: [{ status: 'accepted' }] },
          },
          { _tag: 'Delta', sourceIndex: 43, previousSourceIndex: 42 },
          { _tag: 'Delta', sourceIndex: 43, previousSourceIndex: 42 },
        ]);
        expect(searchOffers[2]).toEqual(usersOffers[2]);
        expect(searchOffers[3]).toEqual(searchOffers[2]);
        expect(
          searchChain
            .select()
            .from(serviceChainDbConfig.schema.selectionAssignments)
            .all(),
        ).toMatchObject([
          { sourceIndex: 42, destinationIndex: 1 },
          { sourceIndex: 43, destinationIndex: 2 },
        ]);
      }).pipe(
        Effect.provide(Layer.effectContext(managedRuntime.contextEffect)),
      ),
  );
  const invalid = 'selection-acknowledgement-invalid';
  const mismatch = 'selection-acknowledgement-mismatch';
  for (const [name, acknowledgedIndex, reply, code, concurrentProgress] of [
    ['a malformed assignment', null, { destinationIndex: 0 }, invalid],
    [
      'an initial position before enrollment',
      null,
      { sourceIndex: 39 },
      mismatch,
    ],
    ['an initial position beyond the tip', null, { sourceIndex: 43 }, mismatch],
    ['an unretained initial position', null, { sourceIndex: 41 }, mismatch],
    ['a different delta position', 40, { sourceIndex: 41 }, mismatch],
    ['a delta after progress changed in flight', 40, {}, mismatch, 42],
    ['an initial after progress changed in flight', null, {}, mismatch, 40],
  ] as const) {
    it.effect(
      `refuses ${name} without advancing or deleting pending changes`,
      () =>
        Effect.gen(function* () {
          const db = yield* openTeam;
          yield* enrollSelectionTx(db, users);
          db.update(selections).set({ tip: 42 }).run();
          const before = db
            .update(subscriptions)
            .set({ enrolledAt: 40, acknowledgedIndex })
            .returning()
            .get()!;
          db.insert(pendingChanges)
            .values(
              yield* selectionDbConfig.tables.pendingChanges.encodeRow({
                selectionId: before.selectionId,
                sourceIndex: 42,
                previousSourceIndex: 40,
                changes: {
                  upserted: [],
                  deleted: [{ modelName: 'teamInvitation', id: 'inv_old' }],
                },
              }),
            )
            .run();
          const pending = db.select().from(pendingChanges).all();
          const queue = makeSelectionFanoutQueue({
            db,
            getRelease: () => teamV2,
            recoveryRegistry: (yield* openSelectionAlarms).recoveryRegistry,
            admit: ({ binding, input }) => {
              if (concurrentProgress !== undefined) {
                db.update(subscriptions)
                  .set({ acknowledgedIndex: concurrentProgress })
                  .run();
              }
              return Effect.succeed({
                binding,
                id: 'cmd_admission',
                destinationIndex: 1,
                sourceIndex: input.sourceIndex,
                ...reply,
              });
            },
          });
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
          actorName: 'memberProfiles',
          namespace: 'members',
        };
        const observed: string[] = [];
        let forge = true;
        const queue = makeSelectionFanoutQueue({
          db,
          getRelease: () => profileService,
          recoveryRegistry: (yield* openSelectionAlarms).recoveryRegistry,
          admit: delivery => {
            const { input, binding } = delivery;
            observed.push(binding.aggregateId);
            return Effect.succeed({
              binding: forge ? { ...binding, aggregateId: 'beacon' } : binding,
              id: 'cmd_profile',
              destinationIndex: 1,
              sourceIndex: input.sourceIndex,
            });
          },
        });
        for (const [aggregateId, tip, previousSourceIndex] of [
          ['acme', 42, 40],
          ['beacon', 41, 0],
        ] as const) {
          yield* enrollSelectionTx(db, { ...binding, aggregateId });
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
        const forged = yield* Effect.exit(queue.deliver(acme.subscriberId));
        expect(Exit.findErrorOption(forged)).toMatchObject({
          value: { code: 'selection-acknowledgement-mismatch' },
        });
        expect(db.select().from(pendingChanges).all()).toEqual(allPending);
        expect(db.select().from(subscriptions).all()).toEqual(before);

        forge = false;
        yield* queue.deliver(beaconId!);
        expect(db.select().from(pendingChanges).all()).toMatchObject([
          { sourceIndex: 42 },
        ]);
        expect(queue.due()).toEqual([acme.subscriberId]);
        yield* queue.deliver(acme.subscriberId);
        expect(db.select().from(pendingChanges).all()).toEqual([]);
        expect(queue.due()).toEqual([]);
        expect(
          db
            .select()
            .from(subscriptions)
            .orderBy(subscriptions.aggregateId)
            .all(),
        ).toMatchObject([
          { aggregateId: 'acme', acknowledgedIndex: 42 },
          { aggregateId: 'beacon', acknowledgedIndex: 41 },
        ]);

        // 44 is missing, so 45 cannot be offered. Beacon remains idle at 41.
        db.update(selections)
          .set({ tip: 45 })
          .where(eq(selections.selectionId, acme.selectionId))
          .run();
        db.insert(pendingChanges)
          .values(
            yield* selectionDbConfig.tables.pendingChanges.encodeRow({
              selectionId: acme.selectionId,
              sourceIndex: 45,
              previousSourceIndex: 44,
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
        expect(observed).toEqual(['acme', 'beacon', 'acme']);
        expect(
          db
            .select()
            .from(subscriptions)
            .where(eq(subscriptions.aggregateId, 'acme'))
            .get()?.acknowledgedIndex,
        ).toBe(42);
        expect(db.select().from(pendingChanges).all()).toMatchObject([
          { sourceIndex: 45 },
        ]);
      }),
  );
});
