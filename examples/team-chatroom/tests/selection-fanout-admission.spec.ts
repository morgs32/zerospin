import { assert, describe, expect, it } from '@effect/vitest';
import { CommandSchema } from '@zerospin/core/contracts/CommandSchema';
import { makeCommandPayloadCodec } from '@zerospin/core/contracts/makeCommandPayloadCodec';
import { makeResourceDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import type { ISelectionBinding } from '@zerospin/core/models/selectionBinding';
import {
  selectionCommandPayload,
  type ISelectionInput,
} from '@zerospin/core/models/selectionInput';
import type { IAnyModels } from '@zerospin/core/models/types';
import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { makeSystemSpec } from '@zerospin/sdk/server';
import { encodeShape, primitives } from '@zerospin/shapes';
import { Deferred, Effect, Exit, Fiber, Schema } from 'effect';
import { identity } from 'effect/Function';
import { afterAll, vi } from 'vitest';

/* oxlint-disable eslint/no-restricted-imports -- Exercise production Chain admission and retained command reads. */
import { admitServiceSelection } from '../../../packages/system-worker/src/AggregateChain/admitServiceSelection.ts';
import { aggregateChainDbConfig } from '../../../packages/system-worker/src/AggregateChain/aggregateChainDbConfig.ts';
import { readAdmittedAggregateCommand } from '../../../packages/system-worker/src/AggregateChain/readAdmittedAggregateCommand.ts';
import {
  readSelectionAssignments,
  readServiceSelectionAssignments,
} from '../../../packages/system-worker/src/commandOperations/selectionAssignments.ts';
import { AggregateSelectionBatchSchema } from '../../../packages/system-worker/src/commandOperations/selectionDelivery.ts';
import type { IRecoveryRegistry } from '../../../packages/system-worker/src/makeRecoveryRegistry/makeRecoveryRegistry.ts';
import { AggregateVersionChains } from '../../../packages/system-worker/src/repoServices/AggregateVersionChains.ts';
import { ServiceVersionChains } from '../../../packages/system-worker/src/repoServices/ServiceVersionChains.ts';
import { admitAggregateSelection } from '../../../packages/system-worker/src/ServiceChain/admitAggregateSelection.ts';
import { applyAggregateSelectionBatch } from '../../../packages/system-worker/src/ServiceChain/applyAggregateSelection.ts';
import { readServiceCommandOccurrence } from '../../../packages/system-worker/src/ServiceChain/readServiceCommandOccurrence.ts';
import { serviceChainDbConfig } from '../../../packages/system-worker/src/ServiceChain/serviceChainDbConfig.ts';
import { serviceVersionRepoDbConfig } from '../../../packages/system-worker/src/ServiceVersionRepo/serviceVersionRepoDbConfig.ts';
import { system } from '../src/zerospin/system.ts';
import { usersV1 } from '../src/zerospin/usersV1.ts';

/* oxlint-enable eslint/no-restricted-imports */
import { openSelectionStorage } from './selection/openSelectionStorage.ts';
import { selectionExecution } from './selection/selectionExecution.ts';
import { profileSystem } from './selectionFixtures.ts';

vi.mock('cloudflare:workers', () => ({ env: {} }));

type IOffer = {
  input: ISelectionInput;
  binding?: ISelectionBinding;
  sourceSystemId?: string;
  commitWithRecovery?: IRecoveryRegistry['commitWithRecovery'];
};

const localHistory = {
  getRepo: () => Effect.die('unexpected compacted history'),
};

const invitation = {
  modelName: 'teamInvitation',
  version: 1,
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
};

const openUsers = Effect.gen(function* () {
  const source = {
    systemId: 'chatroom',
    aggregateName: 'team',
    aggregateVersion: 2,
    aggregateId: 'red',
  };
  const key = { systemId: source.systemId, serviceName: 'users' };
  const binding = {
    ...source,
    ...key,
    serviceVersion: 1,
    actorName: 'invitationPublisher',
    actorVersion: 1,
    namespace: 'invitationPublisher',
  };
  const registered = makeSystemSpec({ system });
  const store = yield* openSelectionStorage(serviceChainDbConfig);
  const { commands, selectionAssignments } = serviceChainDbConfig.schema;
  return {
    binding,
    source,
    registered,
    publisher:
      registered.aggregates.team?.actorVersions.invitationPublisher?.[1],
    key,
    store,
    resource: invitation,
    reopen: store.reopen,
    assignments: () => store.db.select().from(selectionAssignments).all(),
    covered: (through: number, requested = binding) =>
      readSelectionAssignments({ db: store.db, binding: requested, through }),
    admit(offer: IOffer) {
      const {
        input,
        binding: offered = binding,
        sourceSystemId = source.systemId,
        commitWithRecovery = identity,
      } = offer;
      return admitAggregateSelection({
        db: store.db,
        key,
        registered,
        commitWithRecovery,
        delivery: {
          source: { ...source, systemId: sourceSystemId },
          binding: offered,
          input,
        },
      }).pipe(Effect.provideService(ServiceVersionChains, localHistory));
    },
    history: () =>
      store.db
        .select()
        .from(commands)
        .all()
        .map(row => readServiceCommandOccurrence(row, key)),
  };
});

const openOrganization = Effect.gen(function* () {
  const source = {
    systemId: 'chatroom',
    serviceName: 'users',
    serviceVersion: 1,
  };
  const key = {
    systemId: source.systemId,
    aggregateName: 'organization',
    aggregateId: 'acme',
  };
  const binding = {
    ...source,
    ...key,
    aggregateVersion: 1,
    actorName: 'memberProfilePublisher',
    actorVersion: 1,
    namespace: 'memberProfilePublisher',
  };
  const registered = makeSystemSpec({ system: profileSystem });
  const store = yield* openSelectionStorage(aggregateChainDbConfig);
  const { commands, selectionAssignments } = aggregateChainDbConfig.schema;
  store.db
    .insert(aggregateChainDbConfig.schema.commandProgress)
    .values({
      singleton: 1,
      aggregateName: key.aggregateName,
      admittedThroughIndex: 0,
      lastUuidV7: null,
      finalizedThroughIndex: 0,
      compactedThroughIndex: 0,
    })
    .run();
  return {
    binding,
    publisher:
      registered.services.users?.actorVersions.memberProfilePublisher?.[1],
    resource: {
      modelName: 'profile',
      version: 1,
      id: 'pro_alice',
      username: 'alice',
      createdAt: new Date(0),
      updatedAt: new Date(0),
    },
    reopen: store.reopen,
    assignments: () => store.db.select().from(selectionAssignments).all(),
    covered: (through: number, requested = binding) =>
      readServiceSelectionAssignments({
        db: store.db,
        binding: requested,
        through,
      }),
    admit(offer: IOffer) {
      const {
        input,
        binding: offered = binding,
        sourceSystemId = source.systemId,
        commitWithRecovery = identity,
      } = offer;
      return admitServiceSelection({
        db: store.db,
        key,
        registered,
        commitWithRecovery,
        delivery: {
          source: { ...source, systemId: sourceSystemId },
          binding: offered,
          input,
        },
      }).pipe(Effect.provideService(AggregateVersionChains, localHistory));
    },
    history: () =>
      store.db
        .select()
        .from(commands)
        .all()
        .map(row => readAdmittedAggregateCommand(row, key)),
  };
});

const changes = { upserted: [], deleted: [] };
const initial = { _tag: 'Initial', sourceIndex: 42, changes } as const;
const later = { ...initial, sourceIndex: 43 };

const add = {
  _tag: 'Delta',
  previousSourceIndex: 42,
  sourceIndex: 45,
  changes: { upserted: [invitation], deleted: [] },
} as const;
const remove = {
  _tag: 'Delta',
  previousSourceIndex: 45,
  sourceIndex: 47,
  changes: {
    upserted: [],
    deleted: [{ modelName: 'teamInvitation', id: 'inv_offer' }],
  },
} as const;
const restore = { ...add, previousSourceIndex: 47, sourceIndex: 55 };

const { managedRuntime } = makeConfig({ system });
afterAll(() => managedRuntime.dispose());

const openDelivery = Effect.gen(function* () {
  const { source, binding, store, key, registered, history } = yield* openUsers;
  const ownedModels: IAnyModels = usersV1.models;
  const repo = yield* openSelectionStorage(
    makeResourceDbConfig({
      models: ownedModels,
      subscriptions: usersV1.subscriptions,
      otherTables: serviceVersionRepoDbConfig.tables,
    }),
  );
  return {
    source,
    binding,
    history,
    reopen: Effect.andThen(store.reopen, repo.reopen),
    connect(afterApply: Effect.Effect<void> = Effect.void) {
      const { db } = store;
      const { executeCommandOutbox, applied } = selectionExecution({
        db,
        key,
        repo: repo.db,
        serviceRelease: usersV1,
        managedRuntime,
        afterApply,
      });
      const request = {
        db,
        key,
        registered,
        commitWithRecovery: identity,
        executeCommandOutbox,
      };
      return { request, applied };
    },
  };
});

describe('ServiceChain application of Team selections', () => {
  it.effect(
    'ServiceChain acknowledges only the verified prefix and resumes a disconnected suffix after reopening',
    () =>
      Effect.gen(function* () {
        const { binding, source, history, reopen, connect } =
          yield* openDelivery;
        let count = 0;
        const { request, applied } = connect(
          Effect.sync(() => {
            if (++count === 3) throw new Error('Lost Users reply');
          }),
        );
        yield* applyAggregateSelectionBatch({
          ...request,
          delivery: { source, binding, inputs: [initial] },
        });
        const prefix = yield* applyAggregateSelectionBatch({
          ...request,
          delivery: { source, binding, inputs: [add, remove, restore] },
        });
        expect(prefix).toEqual([
          {
            binding,
            sourceIndex: 45,
            destinationIndex: 2,
            id: applied[1]!.id,
            applied: true,
          },
        ]);
        expect(history()).toHaveLength(3);
        const lostId = applied[2]!.id;
        yield* reopen;
        const resumed = connect();
        const suffix = yield* applyAggregateSelectionBatch({
          ...resumed.request,
          delivery: { source, binding, inputs: [remove, restore] },
        });
        expect(suffix).toMatchObject([
          { id: lostId, sourceIndex: 47, destinationIndex: 3, applied: true },
          { sourceIndex: 55, destinationIndex: 4, applied: true },
        ]);
        expect(resumed.applied.map(command => command.serviceIndex)).toEqual([
          4,
        ]);
      }).pipe(Effect.provideService(ServiceVersionChains, localHistory)),
  );

  it.effect(
    'ServiceChain refuses to skip a failed Users application in a later batch',
    () =>
      Effect.gen(function* () {
        const { binding, source, history, reopen, connect } =
          yield* openDelivery;
        const { request } = connect();
        yield* applyAggregateSelectionBatch({
          ...request,
          delivery: { source, binding, inputs: [initial] },
        });
        const other = { ...invitation, id: 'inv_other' };
        const duplicate = {
          ...remove,
          changes: { upserted: [other, other], deleted: [] },
        };
        const prefix = yield* applyAggregateSelectionBatch({
          ...request,
          delivery: { source, binding, inputs: [add, duplicate, restore] },
        });
        expect(prefix).toMatchObject([{ sourceIndex: 45, applied: true }]);
        const before = history();
        expect(before).toMatchObject([
          { sourceIndex: 42 },
          { sourceIndex: 45 },
          { sourceIndex: 47, outcome: null },
        ]);
        yield* reopen;
        const resumed = connect();
        const retry = yield* Effect.exit(
          applyAggregateSelectionBatch({
            ...resumed.request,
            delivery: { source, binding, inputs: [duplicate, restore] },
          }),
        );
        expect(Exit.findDefect(retry)).toMatchObject({
          success: { code: 'operation-unique-conflict' },
        });
        expect(history()).toEqual(before);
        for (const { name, inputs, code } of [
          {
            name: 'skip failed application',
            inputs: [restore],
            code: 'selection-outcome-missing',
          },
          {
            name: 'missing predecessor',
            inputs: [{ ...restore, previousSourceIndex: 50 }],
            code: 'selection-predecessor-mismatch',
          },
        ]) {
          const result = yield* Effect.exit(
            applyAggregateSelectionBatch({
              ...resumed.request,
              delivery: { source, binding, inputs },
            }),
          );
          expect(Exit.findErrorOption(result), name).toMatchObject({
            value: { code },
          });
          expect(history(), name).toEqual(before);
        }
        expect(resumed.applied).toEqual([]);
      }).pipe(Effect.provideService(ServiceVersionChains, localHistory)),
  );

  it.effect(
    'ServiceChain accepts a single baseline or up to 16 linked Team deltas',
    () =>
      Effect.gen(function* () {
        const { source, binding } = yield* openUsers;
        const valid = Schema.is(AggregateSelectionBatchSchema);
        const deltas = Array.from({ length: 17 }, (_, index) => ({
          ...add,
          previousSourceIndex: index * 2,
          sourceIndex: index * 2 + 2,
        }));
        expect(valid({ source, binding, inputs: [initial] })).toBe(true);
        expect(valid({ source, binding, inputs: deltas.slice(0, 16) })).toBe(
          true,
        );
        for (const { name, inputs } of [
          { name: 'empty', inputs: [] },
          { name: 'over limit', inputs: deltas },
          { name: 'mixed baseline', inputs: [initial, add] },
          { name: 'trailing baseline', inputs: [add, initial] },
          {
            name: 'unlinked deltas',
            inputs: [add, { ...remove, previousSourceIndex: 46 }],
          },
          { name: 'repeated delta', inputs: [add, add] },
        ]) {
          expect(valid({ source, binding, inputs }), name).toBe(false);
        }
      }),
  );

  it.effect(
    'ServiceChain rejects incomplete or misaddressed Team changes before admission',
    () =>
      Effect.gen(function* () {
        const { admit, history, assignments } = yield* openUsers;
        yield* admit({ input: initial });
        const before = history();
        const retained = assignments();
        const { respondedByUserId: _omitted, ...incomplete } = invitation;
        for (const { name, upserted = [], deleted = [] } of [
          { name: 'missing nullable attribute', upserted: [incomplete] },
          {
            name: 'null required attribute',
            upserted: [{ ...invitation, requestedByUserId: null }],
          },
          {
            name: 'foreign upsert ID',
            upserted: [{ ...invitation, id: 'mem_offer' }],
          },
          {
            name: 'foreign deletion ID',
            deleted: [{ modelName: 'teamInvitation', id: 'mem_offer' }],
          },
        ]) {
          const result = yield* Effect.exit(
            admit({
              input: {
                _tag: 'Delta',
                previousSourceIndex: 42,
                sourceIndex: 43,
                changes: { upserted, deleted },
              },
            }),
          );
          expect(Exit.findErrorOption(result), name).toMatchObject({
            value: { code: 'selection-binding-mismatch' },
          });
          expect(history(), name).toEqual(before);
          expect(assignments(), name).toEqual(retained);
        }
      }),
  );

  it.effect(
    'ServiceChain checks date and JSON columns before assigning the Team position',
    () =>
      Effect.gen(function* () {
        const { publisher, admit, history, assignments } = yield* openUsers;
        const model = publisher?.exposedModels?.teamInvitation;
        assert.isDefined(model);
        // Extend this admission fixture with the wire forms retained by the source.
        Object.assign(
          model.propertiesShape,
          encodeShape({
            offeredAt: primitives.date(),
            labels: primitives.json({ schema: Schema.Array(Schema.String) }),
          }),
        );
        const offer = {
          ...invitation,
          offeredAt: '2026-01-01T00:00:00.000Z',
          labels: '["welcome"]',
        };
        for (const { name, patch } of [
          { name: 'invalid date', patch: { offeredAt: 'yesterday' } },
          { name: 'malformed JSON', patch: { labels: '[' } },
          { name: 'unencoded JSON', patch: { labels: ['welcome'] } },
        ]) {
          const result = yield* Effect.exit(
            admit({
              input: {
                ...initial,
                changes: { upserted: [{ ...offer, ...patch }], deleted: [] },
              },
            }),
          );
          expect(Exit.findErrorOption(result), name).toMatchObject({
            value: { code: 'selection-binding-mismatch' },
          });
          expect(history(), name).toEqual([]);
          expect(assignments(), name).toEqual([]);
        }
        const input = {
          ...initial,
          changes: { upserted: [offer], deleted: [] },
        };
        const first = yield* admit({ input });
        expect(yield* admit({ input })).toEqual(first);
        expect(history()).toHaveLength(1);
      }),
  );

  it.effect(
    'ServiceChain recovers only the exact Team enrollment snapshot',
    () =>
      Effect.gen(function* () {
        const { admit, history, assignments, reopen } = yield* openUsers;
        const baseline = {
          ...initial,
          changes: { upserted: [invitation], deleted: [] },
        };
        const first = yield* admit({ input: baseline });
        const before = history();
        const retained = assignments();
        yield* reopen;
        const revoked = { ...invitation, status: 'revoked' };
        for (const { name, input } of [
          {
            name: 'different position',
            input: { ...baseline, sourceIndex: 43 },
          },
          {
            name: 'different content',
            input: {
              ...baseline,
              changes: { upserted: [revoked], deleted: [] },
            },
          },
        ]) {
          const result = yield* Effect.exit(admit({ input }));
          expect(Exit.findErrorOption(result), name).toMatchObject({
            value: { code: 'selection-initial-conflict' },
          });
          expect(history(), name).toEqual(before);
          expect(assignments(), name).toEqual(retained);
        }
        expect(yield* admit({ input: baseline })).toEqual(first);
      }),
  );
});

describe.each([
  {
    name: 'ServiceChain',
    open: openUsers,
    retry: initial,
    laterInitial: false,
  },
  {
    name: 'AggregateChain',
    open: openOrganization,
    retry: later,
    laterInitial: true,
  },
])('$name selection admission', ({ open, retry, laterInitial }) => {
  it.effect('refuses an initial selection without publisher opt-in', () =>
    Effect.gen(function* () {
      const { publisher, admit, history, assignments } = yield* open;
      assert.isDefined(publisher);
      Reflect.deleteProperty(publisher, 'subscribable');
      const refusal = yield* Effect.exit<unknown, unknown, never>(
        admit({ input: initial }),
      );
      expect(Exit.findErrorOption(refusal)).toMatchObject({
        value: { code: 'selection-binding-mismatch' },
      });
      expect(history()).toEqual([]);
      expect(assignments()).toEqual([]);
    }),
  );

  it.effect(
    'keeps the first assignment after a lost reply and admits the intervening delta once',
    () =>
      Effect.gen(function* () {
        const { admit, binding, history, resource, covered } = yield* open;
        const { modelName, id } = resource;
        const committed = yield* Deferred.make<void>();
        const inFlight = yield* Effect.forkChild(
          admit({
            input: initial,
            commitWithRecovery: transaction =>
              transaction.pipe(
                Effect.andThen(Deferred.succeed(committed, undefined)),
                Effect.andThen(Effect.never),
              ),
          }),
        );
        yield* Deferred.await(committed);
        yield* Fiber.interrupt(inFlight);
        const [original] = history();
        expect(original).toMatchObject({ sourceIndex: 42 });
        const first = yield* admit({ input: retry });
        expect(first).toMatchObject({
          id: original?.id,
          binding,
          sourceIndex: 42,
          destinationIndex: 1,
        });
        const delta = {
          _tag: 'Delta',
          sourceIndex: 43,
          previousSourceIndex: 42,
          changes: { upserted: [], deleted: [{ modelName, id }] },
        } as const;
        const next = yield* admit({ input: delta });
        expect(next).toMatchObject({
          binding,
          sourceIndex: 43,
          destinationIndex: 2,
        });
        expect(yield* admit({ input: delta })).toEqual(next);
        const baseline = { id: first.id, sourceIndex: 42, destinationIndex: 1 };
        expect(covered(41)).toEqual(laterInitial ? [baseline] : []);
        expect(covered(43)).toEqual([
          baseline,
          { id: next.id, sourceIndex: 43, destinationIndex: 2 },
        ]);
        expect(covered(43, { ...binding, aggregateId: 'beacon' })).toEqual([]);
        expect(history()).toMatchObject([
          { id: first.id, origin: 'selection', sourceIndex: 42 },
          { id: next.id, origin: 'selection', sourceIndex: 43 },
        ]);
      }),
  );

  it.effect(
    'keeps the winning assignment when a delayed initial offer resumes',
    () =>
      Effect.gen(function* () {
        const { admit, binding, history } = yield* open;
        const paused = yield* Deferred.make<void>();
        const resume = yield* Deferred.make<void>();
        const delayed = yield* Effect.forkChild(
          admit({
            input: initial,
            commitWithRecovery: transaction =>
              Deferred.succeed(paused, undefined).pipe(
                Effect.andThen(Deferred.await(resume)),
                Effect.andThen(transaction),
              ),
          }),
        );
        yield* Deferred.await(paused);
        const first = yield* admit({ input: retry });
        expect(first).toMatchObject({
          binding,
          sourceIndex: retry.sourceIndex,
          destinationIndex: 1,
        });
        yield* Deferred.succeed(resume, undefined);
        expect(yield* Fiber.join(delayed)).toEqual(first);
        expect(history()).toMatchObject([
          { id: first.id, sourceIndex: retry.sourceIndex },
        ]);
      }),
  );

  it.effect(
    'retains the empty input at zero through sparse advances and refuses invalid retries',
    () =>
      Effect.gen(function* () {
        const {
          admit,
          binding,
          history,
          resource,
          reopen,
          assignments,
          covered,
        } = yield* open;
        const { modelName, id } = resource;
        const baseline = { ...initial, sourceIndex: 0 };
        const zero = yield* admit({ input: baseline });
        expect(zero).toMatchObject({
          binding,
          sourceIndex: 0,
          destinationIndex: 1,
        });
        const delta = {
          _tag: 'Delta',
          sourceIndex: 40,
          previousSourceIndex: 0,
          changes: { upserted: [], deleted: [{ modelName, id }] },
        } as const;
        const next = yield* admit({ input: delta });
        const retained = assignments();
        expect(retained).toMatchObject([
          { id: zero.id, sourceIndex: 0, destinationIndex: 1 },
          { id: next.id, sourceIndex: 40, destinationIndex: 2 },
        ]);
        yield* reopen;
        expect(yield* admit({ input: baseline })).toEqual(zero);
        expect(assignments()).toEqual(retained);
        expect(covered(0)).toEqual([
          { id: zero.id, sourceIndex: 0, destinationIndex: 1 },
        ]);
        const before = history();
        expect(before).toMatchObject([
          { id: zero.id, origin: 'selection', sourceIndex: 0 },
          { id: next.id, origin: 'selection', sourceIndex: 40 },
        ]);
        expect(
          yield* Schema.decodeUnknownEffect(
            makeCommandPayloadCodec(selectionCommandPayload),
          )(before[0]?.payload),
        ).toEqual({ binding, input: baseline });
        expect(
          Schema.is(CommandSchema)({
            ...before[0],
            origin: 'recorded',
            source: 'ordinary',
            operationIndex: 0,
          }),
        ).toBe(false);
        const successor = {
          ...delta,
          sourceIndex: 42,
          previousSourceIndex: 40,
        };
        const wrongVersion = { ...resource, version: 2 };
        for (const { name, offer, code } of [
          {
            name: 'foreign source System',
            offer: { input: initial, sourceSystemId: 'other' },
            code: 'selection-binding-mismatch',
          },
          {
            name: 'copied initial binding',
            offer: {
              input: initial,
              binding: { ...binding, aggregateId: 'beacon' },
            },
            code: 'selection-binding-mismatch',
          },
          {
            name: 'different delta namespace',
            offer: {
              input: delta,
              binding: { ...binding, namespace: 'other' },
            },
            code: 'selection-binding-mismatch',
          },
          {
            name: 'upsert at an unexposed model version',
            offer: {
              input: {
                ...successor,
                changes: { upserted: [wrongVersion], deleted: [] },
              },
            },
            code: 'selection-binding-mismatch',
          },
          {
            name: 'upsert with an unexposed attribute',
            offer: {
              input: {
                ...successor,
                changes: {
                  upserted: [{ ...resource, private: true }],
                  deleted: [],
                },
              },
            },
            code: 'selection-binding-mismatch',
          },
          {
            name: 'unexposed deletion',
            offer: {
              input: {
                ...successor,
                changes: {
                  upserted: [],
                  deleted: [{ modelName: 'private', id }],
                },
              },
            },
            code: 'selection-binding-mismatch',
          },
          {
            name: 'missing predecessor',
            offer: { input: { ...successor, previousSourceIndex: 41 } },
            code: 'selection-predecessor-mismatch',
          },
          {
            name: 'delta retry with changed predecessor',
            offer: { input: { ...delta, previousSourceIndex: 39 } },
            code: 'selection-delta-conflict',
          },
          {
            name: 'delta retry with changed content',
            offer: {
              input: {
                ...delta,
                changes: {
                  upserted: [],
                  deleted: [{ modelName, id: `${id}_two` }],
                },
              },
            },
            code: 'selection-delta-conflict',
          },
        ]) {
          const refusal = yield* Effect.exit<unknown, unknown, never>(
            admit(offer),
          );
          expect(Exit.findErrorOption(refusal), name).toMatchObject({
            value: { code },
          });
          expect(history(), name).toEqual(before);
          expect(assignments(), name).toEqual(retained);
        }
        expect(yield* admit({ input: successor })).toMatchObject({
          binding,
          sourceIndex: 42,
          destinationIndex: 3,
        });
      }),
  );
});
