import { assert, describe, expect, it } from '@effect/vitest';
import { CommandSchema } from '@zerospin/core/contracts/CommandSchema';
import { makeResourceDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import type { ITx } from '@zerospin/core/drizzle/types';
import type { ISelectionBinding } from '@zerospin/core/models/selectionBinding';
import { type ISelectionInput } from '@zerospin/core/models/selectionInput';
import type { IAnyModels } from '@zerospin/core/models/types';
import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { makeSystemSpec } from '@zerospin/sdk/server';
import { encodeShape, primitives } from '@zerospin/shapes';
import { makeSelectionFanoutQueue } from '@zerospin/system-worker/makeSelectionFanoutQueue/makeSelectionFanoutQueue';
import { Deferred, Effect, Exit, Fiber, Layer, Schema } from 'effect';
import { identity } from 'effect/Function';
import * as TestClock from 'effect/testing/TestClock';
import { afterAll, vi } from 'vitest';

/* oxlint-disable eslint/no-restricted-imports -- Exercise production Chain admission and retained command reads. */
import { materializeCommandTx as materializeService } from '../../../packages/owner-release-worker/src/ServiceVersionRepo/materializeCommandTx.ts';
import { admitDirectAggregateCommandTx } from '../../../packages/system-worker/src/AggregateChain/admitDirectAggregateCommandTx.ts';
import {
  admitServiceSelection,
  admitServiceSelectionBatch,
} from '../../../packages/system-worker/src/AggregateChain/admitServiceSelection.ts';
import { aggregateChainDbConfig } from '../../../packages/system-worker/src/AggregateChain/aggregateChainDbConfig.ts';
import { compactAggregateHistory } from '../../../packages/system-worker/src/AggregateChain/compactAggregateHistory.ts';
import { readAdmittedAggregateCommand } from '../../../packages/system-worker/src/AggregateChain/readAdmittedAggregateCommand.ts';
import { readDeliverableAggregateCommand } from '../../../packages/system-worker/src/AggregateChain/readDeliverableAggregateCommand.ts';
import { readReplayPage } from '../../../packages/system-worker/src/AggregateChain/readReplayPage.ts';
import { recordOriginalCommandOutcomeTx as finalizeAggregate } from '../../../packages/system-worker/src/AggregateChain/recordOriginalCommandOutcomeTx.ts';
import { aggregateVersionArchiveDbConfig } from '../../../packages/system-worker/src/AggregateVersionArchive/aggregateVersionArchiveDbConfig.ts';
import { readLocalAggregateHistoryPage } from '../../../packages/system-worker/src/AggregateVersionChain/aggregateHistoryStorage.ts';
import { aggregateVersionRepoDbConfig } from '../../../packages/system-worker/src/AggregateVersionRepo/aggregateVersionRepoDbConfig.ts';
import { materializeCommandTx as materializeAggregate } from '../../../packages/system-worker/src/AggregateVersionRepo/materializeCommandTx.ts';
import { readSelectionAssignments } from '../../../packages/system-worker/src/commandOperations/selectionAssignments.ts';
import { AggregateSelectionBatchSchema } from '../../../packages/system-worker/src/commandOperations/selectionDelivery.ts';
import type { IRecoveryRegistry } from '../../../packages/system-worker/src/makeRecoveryRegistry/makeRecoveryRegistry.ts';
import {
  aggregateSelectionWhere,
  serviceSelectionWhere,
} from '../../../packages/system-worker/src/makeSelectionFanoutQueue/selectionBindingColumns.ts';
import {
  enrollSelectionTx,
  readSelectionReadinessBound,
  selectionDbConfig,
} from '../../../packages/system-worker/src/makeSelectionFanoutQueue/selectionStorage.ts';
import { AggregateVersionChains } from '../../../packages/system-worker/src/repoServices/AggregateVersionChains.ts';
import { ServiceVersionChains } from '../../../packages/system-worker/src/repoServices/ServiceVersionChains.ts';
import {
  admitAggregateSelection,
  admitAggregateSelectionBatch,
} from '../../../packages/system-worker/src/ServiceChain/admitAggregateSelection.ts';
import { admitDirectServiceCommandTx } from '../../../packages/system-worker/src/ServiceChain/admitDirectServiceCommandTx.ts';
import { compactServiceHistory } from '../../../packages/system-worker/src/ServiceChain/compactServiceHistory.ts';
import { readPendingServiceCommand } from '../../../packages/system-worker/src/ServiceChain/readPendingServiceCommand.ts';
import { readReplayCommandsPage } from '../../../packages/system-worker/src/ServiceChain/readReplayCommandsPage.ts';
import { readServiceCommandOccurrence } from '../../../packages/system-worker/src/ServiceChain/readServiceCommandOccurrence.ts';
import { recordOriginalCommandOutcomeTx as finalizeService } from '../../../packages/system-worker/src/ServiceChain/recordOriginalCommandOutcomeTx.ts';
import { serviceChainDbConfig } from '../../../packages/system-worker/src/ServiceChain/serviceChainDbConfig.ts';
import { readServiceCommandPage } from '../../../packages/system-worker/src/ServiceVersionArchive/readServiceCommandPage.ts';
import { serviceVersionArchiveDbConfig } from '../../../packages/system-worker/src/ServiceVersionArchive/serviceVersionArchiveDbConfig.ts';
import { serviceVersionRepoDbConfig } from '../../../packages/system-worker/src/ServiceVersionRepo/serviceVersionRepoDbConfig.ts';
import { teamInvitationV1 } from '../src/zerospin/models/teamInvitationV1.ts';
import { system } from '../src/zerospin/system.ts';
import { teamV2 } from '../src/zerospin/teamV2.ts';
import { usersV1 } from '../src/zerospin/usersV1.ts';

import { enrollFixtureSelection } from './selection/enrollFixtureSelection.ts';
/* oxlint-enable eslint/no-restricted-imports */
import { exposed as profile } from './selection/exposedProfileV1.ts';
import { makeSelectionKv } from './selection/makeSelectionKv.ts';
import { openSelectionAlarms } from './selection/openSelectionAlarms.ts';
import { openSelectionStorage } from './selection/openSelectionStorage.ts';
import { organization } from './selection/organizationV1.ts';
import { profileService } from './selection/profileServiceV1.ts';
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
      readSelectionAssignments({
        db: store.db,
        binding: requested,
        through,
        streamWhere: aggregateSelectionWhere,
      }),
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
    admitBatch(
      inputs: readonly ISelectionInput[],
      commitWithRecovery: IRecoveryRegistry['commitWithRecovery'] = identity,
    ) {
      return admitAggregateSelectionBatch({
        db: store.db,
        key,
        registered,
        commitWithRecovery,
        delivery: { source, binding, inputs },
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

const openOrganizationAt = Effect.fnUntraced(function* (aggregateId: string) {
  const source = {
    systemId: 'chatroom',
    serviceName: 'users',
    serviceVersion: 1,
  };
  const key = {
    systemId: source.systemId,
    aggregateName: 'organization',
    aggregateId,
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
    key,
    source,
    registered,
    store,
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
      readSelectionAssignments({
        db: store.db,
        binding: requested,
        through,
        streamWhere: serviceSelectionWhere,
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
    admitBatch(
      inputs: readonly ISelectionInput[],
      commitWithRecovery: IRecoveryRegistry['commitWithRecovery'] = identity,
    ) {
      return admitServiceSelectionBatch({
        db: store.db,
        key,
        registered,
        commitWithRecovery,
        delivery: { source, binding, inputs },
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

const openOrganization = openOrganizationAt('acme');

const changes = { upserted: [], deleted: [] };
const initial = {
  _tag: 'Initial',
  previousEndCommandId: null,
  sourceIndex: 42,
  changes,
} as const;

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
    connect(
      afterApply: Effect.Effect<void> = Effect.void,
      beforeApply?: (serviceIndex: number) => Effect.Effect<void>,
    ) {
      const { db } = store;
      const { executeCommandOutbox, applied } = selectionExecution({
        db,
        key,
        repo: repo.db,
        serviceRelease: usersV1,
        managedRuntime,
        afterApply,
        ...(beforeApply === undefined ? {} : { beforeApply }),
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

describe('ServiceChain batch admission of Team selections', () => {
  // 1. Admit only the valid prefix.
  // 2. Lose the reply after the first new transaction.
  // 3. Reopen and recover the exact assignment.
  it.effect(
    'returns the durable prefix and recovers an assignment after a lost reply',
    () =>
      Effect.gen(function* () {
        const { binding, source, history, reopen, connect } =
          yield* openDelivery;
        const { request, applied } = connect();
        yield* admitAggregateSelectionBatch({
          ...request,
          delivery: { source, binding, inputs: [initial] },
        });

        // 1 — Reject the invalid middle delta and leave the suffix unadmitted.
        const invalid = {
          ...remove,
          changes: {
            upserted: [],
            deleted: [{ modelName: 'private', id: 'inv_offer' }],
          },
        };
        const prefix = yield* admitAggregateSelectionBatch({
          ...request,
          delivery: { source, binding, inputs: [add, invalid, restore] },
        });
        expect(prefix).toMatchObject([
          { sourceIndex: 45, destinationIndex: 2 },
        ]);

        // 2 — The original prefix is already assigned when this retry runs.
        const lost = yield* Effect.exit(
          admitAggregateSelectionBatch({
            ...request,
            // The exact retry of add has no new admission transaction. Lose
            // remove's reply after the first new transaction commits.
            commitWithRecovery: transaction =>
              transaction.pipe(
                Effect.andThen(Effect.die('Lost admission reply')),
              ),
            delivery: { source, binding, inputs: [add, remove, restore] },
          }),
        );
        expect(Exit.findDefect(lost)).toMatchObject({
          success: 'Lost admission reply',
        });
        const before = history();
        expect(before).toMatchObject([
          {
            sourceIndex: 42,
            origin: 'subscription',
            admittedAt: expect.any(Date),
          },
          {
            sourceIndex: 45,
            origin: 'subscription',
            admittedAt: expect.any(Date),
          },
          {
            sourceIndex: 47,
            origin: 'subscription',
            admittedAt: expect.any(Date),
          },
        ]);

        // 3 — The committed delta keeps its ID and the suffix gets the next position.
        yield* reopen;
        const resumed = connect();
        const suffix = yield* admitAggregateSelectionBatch({
          ...resumed.request,
          delivery: { source, binding, inputs: [remove, restore] },
        });
        expect(suffix).toMatchObject([
          { id: before[2]!.id, sourceIndex: 47, destinationIndex: 3 },
          { sourceIndex: 55, destinationIndex: 4 },
        ]);
        expect(applied).toEqual([]);
        expect(resumed.applied).toEqual([]);
      }).pipe(Effect.provideService(ServiceVersionChains, localHistory)),
  );

  it.effect(
    'acknowledges durable assignments while Users application is stalled',
    () =>
      Effect.gen(function* () {
        const { binding, source, history, reopen, connect } =
          yield* openDelivery;
        const refuseApplication = (serviceIndex: number) =>
          serviceIndex === 3
            ? Effect.die(new Error('Users application unavailable'))
            : Effect.void;
        const { request, applied } = connect(Effect.void, refuseApplication);
        yield* admitAggregateSelectionBatch({
          ...request,
          delivery: { source, binding, inputs: [initial] },
        });
        const admitted = yield* admitAggregateSelectionBatch({
          ...request,
          delivery: { source, binding, inputs: [add, remove, restore] },
        });
        expect(admitted.map(assignment => assignment.sourceIndex)).toEqual([
          45, 47, 55,
        ]);
        expect(applied).toEqual([]);
        yield* request.executeCommandOutbox.drain();
        yield* request.executeCommandOutbox.drain();
        const stalled = yield* Effect.exit(
          request.executeCommandOutbox.drain(),
        );
        expect(Exit.findDefect(stalled)).toMatchObject({
          success: { message: 'Users application unavailable' },
        });
        expect(applied.map(command => command.serviceIndex)).toEqual([1, 2]);
        const before = history();
        expect(before.slice(2)).toMatchObject([
          {
            sourceIndex: 47,
            origin: 'subscription',
            admittedAt: expect.any(Date),
          },
          {
            sourceIndex: 55,
            origin: 'subscription',
            admittedAt: expect.any(Date),
          },
        ]);
        yield* reopen;
        const resumed = connect(Effect.void, refuseApplication);
        expect(
          yield* admitAggregateSelectionBatch({
            ...resumed.request,
            delivery: { source, binding, inputs: [remove, restore] },
          }),
        ).toEqual(admitted.slice(1));
        const missing = yield* Effect.exit(
          admitAggregateSelectionBatch({
            ...resumed.request,
            delivery: {
              source,
              binding,
              inputs: [
                { ...restore, sourceIndex: 60, previousSourceIndex: 50 },
              ],
            },
          }),
        );
        expect(Exit.findErrorOption(missing)).toMatchObject({
          value: { code: 'selection-predecessor-mismatch' },
        });
        expect(history()).toEqual(before);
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
  { name: 'Users → AggregateChain', open: openOrganization },
  { name: 'Team → ServiceChain', open: openUsers },
])('$name projected row admission', ({ open }) => {
  // 1. Round-trip projected rows through publisher storage.
  // 2. Compare refused fields with valid admission.
  // 3. Reopen and repeat both exact offers.
  it.effect(
    'checks date and JSON wire fields before assigning a source position',
    () =>
      Effect.gen(function* () {
        const { publisher, resource, admit, history, assignments, reopen } =
          yield* open;
        const model = publisher?.exposedModels?.[resource.modelName];
        assert.isDefined(model);
        // Extend the retained projection so both admissions exercise authored
        // dates and JSON without changing the application's declarations.
        Object.assign(
          model.propertiesShape,
          encodeShape({
            offeredAt: primitives.date(),
            expiresOn: primitives.date({ nullable: true }),
            labels: primitives.json({
              schema: Schema.Array(
                Schema.String.annotate({ identifier: 'SelectionLabel' }),
              ),
            }),
          }),
        );

        // 1 — Exercise both nullable dates and encoded JSON.
        const offeredAt = new Date('2026-01-01T00:00:00.000Z');
        const expiresOn = new Date('2026-01-02T00:00:00.000Z');
        const labels = '["welcome"]';
        const rows = [
          { ...resource, offeredAt, expiresOn: null, labels },
          {
            ...resource,
            id: resource.id + '_next',
            offeredAt,
            expiresOn,
            labels,
          },
        ];
        const pending = selectionDbConfig.tables.pendingChanges;
        const retained = yield* pending.encodeRow({
          selectionId: 1,
          sourceIndex: 45,
          previousSourceIndex: 42,
          changes: { upserted: rows, deleted: [] },
        });
        const decoded = yield* pending.decodeRow(retained);
        expect(decoded.changes.upserted).toEqual([
          { ...rows[0], offeredAt: '2026-01-01T00:00:00.000Z' },
          {
            ...rows[1],
            offeredAt: '2026-01-01T00:00:00.000Z',
            expiresOn: '2026-01-02T00:00:00.000Z',
          },
        ]);

        const baselines = selectionDbConfig.tables.pendingBaselines;
        const frozen = yield* baselines.encodeRow({
          subscriberId: 1,
          resources: rows,
        });
        const baseline = yield* baselines.decodeRow(frozen);
        expect(baseline.resources).toEqual(decoded.changes.upserted);
        const start = {
          ...initial,
          changes: { upserted: baseline.resources, deleted: [] },
        };
        const input = {
          _tag: 'Delta',
          sourceIndex: decoded.sourceIndex,
          previousSourceIndex: decoded.previousSourceIndex,
          changes: decoded.changes,
        } as const;

        // 2 — Each malformed offer leaves both command history and assignments intact.
        const invalidFields = [
          { name: 'invalid date', patch: { offeredAt: 'yesterday' } },
          { name: 'unencoded date', patch: { offeredAt } },
          { name: 'unencoded nullable date', patch: { expiresOn } },
          { name: 'malformed JSON', patch: { labels: '[' } },
          { name: 'invalid JSON projection', patch: { labels: '[42]' } },
          { name: 'unencoded JSON', patch: { labels: ['welcome'] } },
        ];
        expect(history()).toEqual([]);
        expect(assignments()).toEqual([]);
        const accepted = [];
        for (const selection of [start, input]) {
          const before = history();
          const beforeAssignments = assignments();
          for (const { name, patch } of invalidFields) {
            const invalid = {
              ...selection,
              changes: {
                upserted: [{ ...selection.changes.upserted[0]!, ...patch }],
                deleted: [],
              },
            };
            const result = yield* Effect.exit<unknown, unknown, never>(
              admit({ input: invalid }),
            );
            expect(Exit.findErrorOption(result), name).toMatchObject({
              value: { code: 'selection-binding-mismatch' },
            });
            expect(history(), name).toEqual(before);
            expect(assignments(), name).toEqual(beforeAssignments);
          }

          accepted.push(yield* admit({ input: selection }));
        }
        const [startAssignment, assignment] = accepted;
        expect(startAssignment).toMatchObject({
          sourceIndex: 42,
          destinationIndex: 1,
        });
        expect(assignment).toMatchObject({
          sourceIndex: 45,
          destinationIndex: 2,
        });
        const admitted = history();
        expect(admitted).toMatchObject([
          { sourceIndex: 42, payload: { rows: baseline.resources } },
          { sourceIndex: 45, payload: input.changes },
        ]);

        // 3 — The same assignments survive the durable reopen.
        yield* reopen;
        expect(yield* admit({ input: start })).toEqual(startAssignment);
        expect(yield* admit({ input })).toEqual(assignment);
        expect(history()).toEqual(admitted);
        expect(assignments()).toHaveLength(2);
      }),
  );
});

it.effect(
  'AggregateChain acknowledges only its durable Service prefix and reuses its assignments',
  () =>
    Effect.gen(function* () {
      const { admitBatch, history, resource } = yield* openOrganization;
      yield* admitBatch([initial]);
      const first = {
        _tag: 'Delta',
        previousSourceIndex: initial.sourceIndex,
        sourceIndex: 45,
        changes: { upserted: [resource], deleted: [] },
      } as const;
      const second = {
        _tag: 'Delta',
        previousSourceIndex: first.sourceIndex,
        sourceIndex: 47,
        changes: {
          upserted: [],
          deleted: [{ modelName: resource.modelName, id: resource.id }],
        },
      } as const;
      const rejected = {
        ...second,
        changes: { upserted: [resource, resource], deleted: [] },
      };
      const prefix = yield* admitBatch([first, rejected]);
      expect(prefix).toMatchObject([{ destinationIndex: 2, sourceIndex: 45 }]);
      expect(history()).toHaveLength(2);
      expect(yield* admitBatch([first, rejected])).toEqual(prefix);
      expect(yield* admitBatch([first, second])).toMatchObject([
        prefix[0]!,
        { destinationIndex: 3, sourceIndex: 47 },
      ]);
      expect(history()).toHaveLength(3);
    }),
);

describe.each([
  {
    name: 'ServiceChain',
    open: openUsers,
    retry: initial,
  },
  {
    name: 'AggregateChain',
    open: openOrganization,
    retry: initial,
  },
])('$name selection admission', ({ open, retry }) => {
  it.effect(
    'finalizes a private update once without assigning an original release',
    () =>
      Effect.gen(function* () {
        const { binding, admit, history, reopen, store } = yield* open;
        const assignment = yield* admit({ input: initial });
        const [start] = history();
        assert.isDefined(start);
        const toService = 'serviceIndex' in start;
        expect(start).toEqual({
          id: assignment.id,
          origin: 'subscription',
          commandName: 'startSubscription',
          contractVersion: 1,
          sourceIndex: 42,
          admittedAt: expect.any(Date),
          ...(toService
            ? {
                serviceName: binding.serviceName,
                serviceIndex: 1,
                publisherName: binding.aggregateName,
                publisherVersion: binding.aggregateVersion,
              }
            : {
                aggregateName: binding.aggregateName,
                aggregateId: binding.aggregateId,
                aggregateIndex: 1,
                publisherName: binding.serviceName,
                publisherVersion: binding.serviceVersion,
              }),
          payload: {
            subscription: binding.namespace,
            rows: [],
            ...(toService ? { sourceAggregateId: binding.aggregateId } : {}),
          },
        });
        yield* reopen;
        expect(yield* admit({ input: initial })).toEqual(assignment);
        expect(history()).toEqual([start]);
        const finalized = toService
          ? store.db
              .select()
              .from(serviceChainDbConfig.schema.finalizedPosition)
              .get()?.lastIndex
          : store.db
              .select()
              .from(aggregateChainDbConfig.schema.commandProgress)
              .get()?.finalizedThroughIndex;
        expect(finalized).toBe(1);
      }),
  );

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
        expect(covered(41)).toEqual([]);
        expect(covered(43)).toEqual([
          baseline,
          { id: next.id, sourceIndex: 43, destinationIndex: 2 },
        ]);
        expect(covered(43, { ...binding, aggregateId: 'beacon' })).toEqual([]);
        expect(history()).toMatchObject([
          { id: first.id, origin: 'subscription', sourceIndex: 42 },
          { id: next.id, origin: 'subscription', sourceIndex: 43 },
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
        const first = yield* admit({ input: { ...retry, sourceIndex: 43 } });
        expect(first).toMatchObject({
          binding,
          sourceIndex: 43,
          destinationIndex: 1,
        });
        yield* Deferred.succeed(resume, undefined);
        const refused = yield* Effect.exit(Fiber.join(delayed));
        expect(Exit.findErrorOption(refused)).toMatchObject({
          value: { code: 'selection-initial-conflict' },
        });
        expect(history()).toMatchObject([{ id: first.id, sourceIndex: 43 }]);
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
        const duplicate = yield* Effect.exit<unknown, unknown, never>(
          admit({
            input: {
              ...baseline,
              changes: { upserted: [resource, resource], deleted: [] },
            },
          }),
        );
        expect(Exit.findErrorOption(duplicate)).toMatchObject({
          value: { code: 'selection-binding-mismatch' },
        });
        expect(history()).toEqual([]);
        expect(assignments()).toEqual([]);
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
          { id: zero.id, origin: 'subscription', sourceIndex: 0 },
          { id: next.id, origin: 'subscription', sourceIndex: 40 },
        ]);
        expect(before[0]?.payload).toEqual({
          subscription: binding.namespace,
          rows: [],
          ...('serviceIndex' in before[0]!
            ? { sourceAggregateId: binding.aggregateId }
            : {}),
        });
        expect(
          Schema.decodeUnknownResult(CommandSchema)(
            {
              ...before[0],
              origin: 'operation',
              source: 'ordinary',
              operationIndex: 0,
            },
            { onExcessProperty: 'error' },
          )._tag,
        ).toBe('Failure');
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

// Seed linked publisher offers at the queue seam. Each test exercises real
// Chain admission transactions independently of publisher materialization.
const openBatchPublisher = Effect.fnUntraced(function* (props: {
  binding: ISelectionBinding;
  publisher: Parameters<typeof enrollFixtureSelection>[2];
}) {
  const { binding, publisher } = props;
  const models: IAnyModels = publisher.models;
  const storage = yield* openSelectionStorage(
    makeResourceDbConfig({ models, otherTables: selectionDbConfig.tables }),
  );
  const { selections, subscriptions, pendingChanges } =
    selectionDbConfig.schema;
  yield* enrollFixtureSelection(storage.db, binding, publisher);
  const { subscriberId, selectionId } = storage.db
    .select()
    .from(subscriptions)
    .get()!;
  return {
    storage,
    subscriberId,
    cursor: () =>
      storage.db.select().from(subscriptions).get()?.acknowledgedIndex,
    pending: () =>
      storage.db
        .select()
        .from(pendingChanges)
        .orderBy(pendingChanges.sourceIndex)
        .all(),
    stagePublisherDeltas: Effect.fnUntraced(function* (
      deltas: readonly Extract<ISelectionInput, { _tag: 'Delta' }>[],
    ) {
      for (const { sourceIndex, previousSourceIndex, changes } of deltas) {
        storage.db
          .insert(pendingChanges)
          .values(
            yield* selectionDbConfig.tables.pendingChanges.encodeRow({
              selectionId,
              sourceIndex,
              previousSourceIndex,
              changes,
            }),
          )
          .run();
      }
      storage.db
        .update(selections)
        .set({ tip: deltas.at(-1)!.sourceIndex })
        .run();
    }),
  };
});

const publisherBatchCases = [
  {
    name: 'Users → AggregateChain',
    open: openOrganization,
    publisher: profileService,
    admitSelection: 'admitServiceSelection',
    index: 'aggregateIndex',
    capacityError: 'aggregate-admission-backlog-full',
  },
  {
    name: 'Team → ServiceChain',
    open: openUsers,
    publisher: teamV2,
    admitSelection: 'admitAggregateSelection',
    index: 'serviceIndex',
    capacityError: 'service-admission-backlog-full',
  },
] as const;

function linkedPublisherDeltas(
  resource: Extract<
    ISelectionInput,
    { _tag: 'Delta' }
  >['changes']['upserted'][number],
  count: number,
) {
  return Array.from({ length: count }, (_, i) => ({
    _tag: 'Delta' as const,
    sourceIndex: i + 1,
    previousSourceIndex: i,
    changes: {
      upserted: [{ ...resource, updatedAt: new Date(i + 1) }],
      deleted: [],
    },
  }));
}

describe.each(publisherBatchCases)('$name batch recovery', testCase => {
  const { open, publisher, admitSelection, index } = testCase;

  it.effect('refuses a stored graph for another subscribing owner', () =>
    Effect.gen(function* () {
      const { binding, resource, admitBatch } = yield* open;
      const { storage, subscriberId, stagePublisherDeltas } =
        yield* openBatchPublisher({ binding, publisher });
      const { recoveryRegistry } = yield* openSelectionAlarms;
      const send = vi.fn(({ inputs }: { inputs: readonly ISelectionInput[] }) =>
        admitBatch(inputs),
      );
      const aggregatePublishes = admitSelection === 'admitAggregateSelection';
      const queue = makeSelectionFanoutQueue({
        db: storage.db,
        recoveryRegistry,
        ...(aggregatePublishes
          ? { admitAggregateSelection: send }
          : { admitServiceSelection: send }),
      });
      expect(yield* queue.deliver(subscriberId)).toBe(0);

      storage.db
        .update(selectionDbConfig.schema.selections)
        .set(
          aggregatePublishes
            ? { serviceName: 'anotherService' }
            : { aggregateName: 'anotherAggregate' },
        )
        .run();
      const readiness = yield* Effect.exit(queue.catchup(binding));
      expect(Exit.findErrorOption(readiness)).toMatchObject({
        value: { code: 'selection-binding-mismatch' },
      });

      yield* stagePublisherDeltas(linkedPublisherDeltas(resource, 1));
      const delivery = yield* Effect.exit(queue.deliver(subscriberId));
      expect(Exit.findErrorOption(delivery)).toMatchObject({
        value: { code: 'selection-binding-mismatch' },
      });
      expect(send).toHaveBeenCalledTimes(1);
    }),
  );

  // 1. Capture the initial bound and advance the publisher.
  // 2. Separate a fresh initialization and other streams.
  // 3. Drain the old interval through its admitted End.
  // 4. Refuse the stale initialization and keep the old state.
  // 5. Open a clean successor under a new ID.
  it.effect('reuses one readiness bound across eligible evaluators', () =>
    Effect.gen(function* () {
      const {
        binding,
        resource,
        admitBatch,
        assignments,
        history: admittedCommands,
      } = yield* open;
      const { storage, subscriberId, stagePublisherDeltas } =
        yield* openBatchPublisher({ binding, publisher });
      const kv = makeSelectionKv();
      const aggregatePublishes = admitSelection === 'admitAggregateSelection';
      const streamWhere = aggregatePublishes
        ? aggregateSelectionWhere
        : serviceSelectionWhere;
      const publisherVersion = aggregatePublishes
        ? binding.aggregateVersion
        : binding.serviceVersion;
      const sibling = aggregatePublishes
        ? { ...binding, serviceVersion: binding.serviceVersion + 1 }
        : { ...binding, aggregateVersion: binding.aggregateVersion + 1 };

      // 1 — The original initialization must retain its earlier position under the sibling.
      const original = { kv, initializationId: 'original', publisherVersion };
      const fresh = { ...original, initializationId: 'fresh' };
      yield* enrollSelectionTx(
        storage.db,
        binding,
        publisher,
        () => 0,
        streamWhere,
        original,
      );
      yield* stagePublisherDeltas(linkedPublisherDeltas(resource, 1));
      yield* enrollSelectionTx(
        storage.db,
        sibling,
        publisher,
        () => 1,
        streamWhere,
        original,
      );
      expect(readSelectionReadinessBound(sibling, original)).toEqual({
        materializedThrough: 0,
        selectedThrough: 0,
        subscriberId,
      });

      // 2 — A new ID sees later progress, while distinct streams have no saved bound.
      yield* enrollSelectionTx(
        storage.db,
        sibling,
        publisher,
        () => 1,
        streamWhere,
        fresh,
      );
      expect(readSelectionReadinessBound(sibling, fresh)).toEqual({
        materializedThrough: 1,
        selectedThrough: 1,
        subscriberId,
      });
      const independent = { ...binding, aggregateId: 'beacon' };
      expect(
        readSelectionReadinessBound(independent, original),
      ).toBeUndefined();
      const anotherPublisher = {
        ...original,
        publisherVersion: publisherVersion + 1,
      };
      expect(
        readSelectionReadinessBound(sibling, anotherPublisher),
      ).toBeUndefined();

      // 3 — Use the real Chain for the start, delta and end.
      const send = ({ inputs }: { inputs: readonly ISelectionInput[] }) =>
        admitBatch(inputs);
      const { recoveryRegistry } = yield* openSelectionAlarms;
      const queue = makeSelectionFanoutQueue({
        db: storage.db,
        recoveryRegistry,
        ...(aggregatePublishes
          ? { admitAggregateSelection: send }
          : { admitServiceSelection: send }),
      });
      expect(yield* queue.deliver(subscriberId)).toBe(0);
      const stop = { binding, keepStream: false };
      expect(yield* queue.stop(stop, () => 1)).toBe(false);
      expect(yield* queue.deliver(subscriberId)).toBe(1);
      yield* queue.deliver(subscriberId);
      expect(yield* queue.stop(stop, () => 1)).toBe(true);

      const { subscriptions, pendingBaselines, retiredSelectionEvaluators } =
        selectionDbConfig.schema;
      const closed = storage.db.select().from(subscriptions).all();
      const tombstones = storage.db
        .select()
        .from(retiredSelectionEvaluators)
        .all();
      const end = assignments().at(-1);
      expect(admittedCommands().at(-1)).toMatchObject({
        commandName: 'endSubscription',
        id: end?.id,
      });
      expect(closed).toMatchObject([{ subscriberId, endCommandId: end?.id }]);
      expect(storage.db.select().from(pendingBaselines).all()).toEqual([]);

      // 4 — The failed successor enrollment must roll back its baseline and progress writes.
      const savedEntries = [...kv.list()];
      const stale = yield* Effect.exit(
        enrollSelectionTx(
          storage.db,
          sibling,
          publisher,
          () => 1,
          streamWhere,
          original,
        ),
      );
      expect(Exit.findErrorOption(stale)).toMatchObject({
        value: { code: 'selection-binding-mismatch' },
      });
      expect(storage.db.select().from(subscriptions).all()).toEqual(closed);
      expect(
        storage.db.select().from(retiredSelectionEvaluators).all(),
      ).toEqual(tombstones);
      expect(storage.db.select().from(pendingBaselines).all()).toEqual([]);
      expect([...kv.list()]).toEqual(savedEntries);
      expect(queue.due()).toEqual([]);

      // 5 — The next subscriber ID and acknowledged end carry across the transition.
      const successor = { ...original, initializationId: 'successor' };
      yield* enrollSelectionTx(
        storage.db,
        sibling,
        publisher,
        () => 1,
        streamWhere,
        successor,
      );
      expect(queue.due()).toEqual([subscriberId + 1]);
      expect(storage.db.select().from(subscriptions).all()).toMatchObject([
        {
          subscriberId: subscriberId + 1,
          previousEndCommandId: end?.id,
        },
      ]);
      expect(storage.db.select().from(pendingBaselines).all()).toMatchObject([
        {
          subscriberId: subscriberId + 1,
        },
      ]);
    }),
  );
  // 1. Drop the start reply after actual Chain admission.
  // 2. Reopen storage and retry the start.
  it.effect('recovers the committed start when its first reply is lost', () =>
    Effect.gen(function* () {
      const chain = yield* open;
      const { binding, history, assignments } = chain;
      const { storage, subscriberId, cursor } = yield* openBatchPublisher({
        binding,
        publisher,
      });

      // 1 — The queue keeps the baseline and has no acknowledged position.
      let loseReply = true;
      const send = ({ inputs }: { inputs: readonly ISelectionInput[] }) =>
        Effect.gen(function* () {
          expect(inputs[0]?._tag).toBe('Initial');
          const reply = yield* chain.admitBatch(inputs);
          return loseReply
            ? yield* Effect.fail('lost committed start reply')
            : reply;
        });
      const connect = (recoveryRegistry: IRecoveryRegistry) =>
        makeSelectionFanoutQueue({
          db: storage.db,
          recoveryRegistry,
          ...(admitSelection === 'admitServiceSelection'
            ? { admitServiceSelection: send }
            : { admitAggregateSelection: send }),
        });
      const queue = connect((yield* openSelectionAlarms).recoveryRegistry);
      expect(
        Exit.findErrorOption(yield* Effect.exit(queue.deliver(subscriberId))),
      ).toMatchObject({
        value: 'lost committed start reply',
      });
      const admitted = history();
      const retained = assignments();
      expect(admitted).toMatchObject([
        {
          commandName: 'startSubscription',
          sourceIndex: 0,
          admittedAt: expect.any(Date),
        },
      ]);
      expect(retained).toMatchObject([
        { id: admitted[0]?.id, destinationIndex: 1 },
      ]);
      expect(cursor()).toBeNull();
      expect(queue.due()).toEqual([subscriberId]);

      // 2 — The publisher records the existing start assignment and clears its pending delivery.
      yield* storage.reopen;
      loseReply = false;
      const recovered = connect((yield* openSelectionAlarms).recoveryRegistry);
      expect(yield* recovered.deliver(subscriberId)).toBe(0);
      expect(history()).toEqual(admitted);
      expect(assignments()).toEqual(retained);
      expect(
        storage.db.select().from(selectionDbConfig.schema.subscriptions).all(),
      ).toMatchObject([
        { subscriberId, startCommandId: admitted[0]?.id, destinationIndex: 1 },
      ]);
      expect(recovered.due()).toEqual([]);
    }),
  );
  // 1. Hold original requests outside Chain admission.
  // 2. Reach the deadline without admitting or acknowledging either original.
  // 3. Retry successfully while the original requests remain held.
  // 4. Release the originals and compare exact durable results.
  it.effect(
    'times out the original start and end requests, then recovers their late Chain assignments',
    () =>
      Effect.gen(function* () {
        const chain = yield* open;
        const { binding, history, assignments } = chain;
        const { storage, subscriberId, cursor } = yield* openBatchPublisher({
          binding,
          publisher,
        });

        // 1 — Receiver operations have a separate lifetime from the publisher’s wait.
        const scope = yield* Effect.scope;
        const resume = yield* Deferred.make<void>();
        type IReply = Effect.Success<ReturnType<typeof chain.admitBatch>>;
        const originalResults = new Map<
          'Initial' | 'End',
          Deferred.Deferred<IReply, unknown>
        >();
        const held = new Map<'Initial' | 'End', Deferred.Deferred<void>>();
        const retries = new Map<'Initial' | 'End', IReply>();
        const send = ({ inputs }: { inputs: readonly ISelectionInput[] }) =>
          Effect.gen(function* () {
            const tag = inputs[0]!._tag;
            assert(tag === 'Initial' || tag === 'End');
            if (originalResults.has(tag)) {
              const result = yield* chain.admitBatch(inputs);
              retries.set(tag, result);
              return result;
            }
            const result = yield* Deferred.make<IReply, unknown>();
            originalResults.set(tag, result);
            // The receiver owns the request once it crosses the RPC boundary.
            // Interrupting the publisher's await must leave this operation alive.
            yield* Effect.forkIn(
              Deferred.succeed(held.get(tag)!, undefined).pipe(
                Effect.andThen(Deferred.await(resume)),
                Effect.andThen(chain.admitBatch(inputs)),
                Effect.exit,
                Effect.flatMap(exit => Deferred.done(result, exit)),
              ),
              scope,
            );
            return yield* Deferred.await(result);
          });
        const connect = (recoveryRegistry: IRecoveryRegistry) =>
          makeSelectionFanoutQueue({
            db: storage.db,
            recoveryRegistry,
            ...(admitSelection === 'admitServiceSelection'
              ? { admitServiceSelection: send }
              : { admitAggregateSelection: send }),
          });
        let queue = connect((yield* openSelectionAlarms).recoveryRegistry);
        const stop = { binding, keepStream: false };
        for (const tag of ['Initial', 'End'] as const) {
          if (tag === 'End') {
            expect(yield* queue.stop(stop, () => 0)).toBe(false);
          }
          const before = history();
          const previousAssignments = assignments();
          const barrier = yield* Deferred.make<void>();
          held.set(tag, barrier);

          // 2 — Check the last millisecond before expiry and the deadline itself.
          const delivery = yield* Effect.forkChild(queue.deliver(subscriberId));
          yield* Deferred.await(barrier);
          expect(history()).toEqual(before);
          expect(assignments()).toEqual(previousAssignments);
          expect(queue.due()).toEqual([subscriberId]);
          yield* TestClock.adjust(29_999);
          expect(delivery.pollUnsafe()).toBeUndefined();
          yield* TestClock.adjust(1);
          expect(
            Exit.findErrorOption(yield* Fiber.await(delivery)),
          ).toMatchObject({
            value: { code: 'selection-admission-timeout' },
          });
          expect(cursor()).toBe(tag === 'Initial' ? null : 0);
          expect(queue.due()).toEqual([subscriberId]);
          expect(assignments()).toEqual(previousAssignments);

          // 3 — Reopen before the end retry to read the persisted stop.
          if (tag === 'End') {
            yield* storage.reopen;
            queue = connect((yield* openSelectionAlarms).recoveryRegistry);
          }
          expect(yield* queue.deliver(subscriberId)).toBe(0);
          expect(queue.due()).toEqual([]);
          expect(retries.get(tag)).toMatchObject([
            {
              binding,
              sourceIndex: 0,
              destinationIndex: before.length + 1,
              id: history().at(-1)?.id,
            },
          ]);
          expect(yield* Deferred.isDone(originalResults.get(tag)!)).toBe(false);
        }
        expect(yield* queue.stop(stop, () => 0)).toBe(true);
        const retainedHistory = history();
        const retainedAssignments = assignments();
        const retainedProgress = storage.db
          .select()
          .from(selectionDbConfig.schema.subscriptions)
          .all();
        expect(retainedHistory).toMatchObject([
          {
            commandName: 'startSubscription',
            sourceIndex: 0,
            admittedAt: expect.any(Date),
          },
          {
            commandName: 'endSubscription',
            sourceIndex: 0,
            admittedAt: expect.any(Date),
          },
        ]);
        expect(retainedAssignments).toHaveLength(2);
        expect(retainedHistory[0]?.id).not.toBe(retainedHistory[1]?.id);

        // 4 — The late requests return the same assignments without changing history or publisher progress.
        yield* Deferred.succeed(resume, undefined);
        for (const [tag, original] of originalResults) {
          expect(yield* Deferred.await(original)).toEqual(retries.get(tag));
        }
        expect(history()).toEqual(retainedHistory);
        expect(assignments()).toEqual(retainedAssignments);
        expect(
          storage.db
            .select()
            .from(selectionDbConfig.schema.subscriptions)
            .all(),
        ).toEqual(retainedProgress);
        expect(yield* queue.stop(stop, () => 0)).toBe(true);
      }),
  );

  // 1. Admit a baseline and hold the eighth delta.
  // 2. Overlap the held admission and lose its eventual reply.
  // 3. Reopen both sides and retry from the durable cursor.
  it.effect(
    'recovers a lost reply after a middle delta was held inside admission',
    () =>
      Effect.gen(function* () {
        const chain = yield* open;
        const { binding, resource, history, assignments } = chain;
        const { storage, subscriberId, cursor, pending, stagePublisherDeltas } =
          yield* openBatchPublisher({ binding, publisher });

        const held = yield* Deferred.make<void>();
        const resume = yield* Deferred.make<void>();
        const offers: (readonly ISelectionInput[])[] = [];
        const replies: Effect.Success<ReturnType<typeof chain.admitBatch>>[] =
          [];
        const send = ({
          inputs,
          binding: offered,
        }: {
          inputs: readonly ISelectionInput[];
          binding: ISelectionBinding;
        }) =>
          Effect.gen(function* () {
            expect(offered).toEqual(binding);
            offers.push(inputs);
            if (inputs[0]?._tag === 'Initial') {
              return yield* chain.admitBatch(inputs);
            }
            if (replies.length) {
              const reply = yield* chain.admitBatch(inputs);
              replies.push(reply);
              return reply;
            }

            // Each Chain invokes commitWithRecovery for each entry in order.
            // Hold the eighth before its transaction starts.
            let entry = 0;
            const reply = yield* chain.admitBatch(inputs, transaction => {
              if (++entry !== 8) return transaction;
              return Deferred.succeed(held, undefined).pipe(
                Effect.andThen(Deferred.await(resume)),
                Effect.andThen(transaction),
              );
            });
            replies.push(reply);
            return yield* Effect.fail('lost committed batch reply');
          });
        const connect = (recoveryRegistry: IRecoveryRegistry) =>
          makeSelectionFanoutQueue({
            db: storage.db,
            recoveryRegistry,
            ...(admitSelection === 'admitServiceSelection'
              ? { admitServiceSelection: send }
              : { admitAggregateSelection: send }),
          });
        let queue = connect((yield* openSelectionAlarms).recoveryRegistry);
        expect(yield* queue.deliver(subscriberId)).toBe(0);

        // 1 — Only the earlier deltas may commit while the eighth is held.
        const deltas = linkedPublisherDeltas(resource, 16);
        yield* stagePublisherDeltas(deltas);
        const retained = pending();

        const delivery = yield* Effect.forkChild(queue.deliver(subscriberId));
        yield* Deferred.await(held);
        const prefix = history();
        expect(prefix).toMatchObject(
          Array.from({ length: 8 }, (_, sourceIndex) => ({ sourceIndex })),
        );
        expect(assignments()).toHaveLength(8);
        expect(cursor()).toBe(0);
        expect(pending()).toEqual(retained);

        // 2 — The eighth delta already has its assignment when the original request resumes.
        const overlap = yield* chain.admitBatch(deltas.slice(0, 8));
        expect(history().slice(0, 8)).toEqual(prefix);
        const eighth = history()[8];
        expect(eighth).toMatchObject({
          sourceIndex: 8,
          admittedAt: expect.any(Date),
        });
        yield* Deferred.succeed(resume, undefined);
        const lost = yield* Effect.exit(Fiber.join(delivery));
        expect(Exit.findErrorOption(lost)).toMatchObject({
          value: 'lost committed batch reply',
        });
        const committed = history();
        const committedAssignments = assignments();
        expect(committed.slice(0, 9)).toEqual([...prefix, eighth]);
        expect(committed.slice(1)).toMatchObject(
          deltas.map(({ sourceIndex, previousSourceIndex }, i) => ({
            sourceIndex,
            [index]: i + 2,
            admittedAt: expect.any(Date),
            payload: { previousSourceIndex },
          })),
        );
        expect(new Set(committed.map(command => command.id)).size).toBe(17);
        expect(committedAssignments).toHaveLength(17);
        expect(replies[0]).toMatchObject(
          committed.slice(1).map((command, i) => ({
            id: command.id,
            binding,
            sourceIndex: i + 1,
            destinationIndex: i + 2,
          })),
        );
        expect(overlap).toEqual(replies[0]?.slice(0, 8));
        expect(cursor()).toBe(0);
        expect(pending()).toEqual(retained);

        // 3 — The full retry recovers every assignment and clears pending payloads.
        yield* chain.reopen;
        yield* storage.reopen;
        queue = connect((yield* openSelectionAlarms).recoveryRegistry);
        expect(cursor()).toBe(0);
        expect(pending()).toEqual(retained);
        expect(yield* queue.deliver(subscriberId)).toBe(16);
        expect(offers.slice(1)).toEqual([deltas, deltas]);
        expect(replies[1]).toEqual(replies[0]);
        expect(history()).toEqual(committed);
        expect(assignments()).toEqual(committedAssignments);
        expect(cursor()).toBe(16);
        expect(pending()).toEqual([]);
        expect(queue.due()).toEqual([]);
      }),
  );
});

describe.each(publisherBatchCases)(
  '$name publisher delivery at capacity',
  testCase => {
    const { open, publisher, admitSelection, index, capacityError } = testCase;
    // 1. Fill the Chain and verify its prefix refusal.
    // 2. Free four positions, then lose the committed reply.
    // 3. Resume delivery after more publication progress.
    it.effect(
      'acknowledges only the durable 16-delta offer prefix and reuses lost assignments',
      () =>
        Effect.gen(function* () {
          const chain = yield* open;
          const { binding, resource, history, assignments, admit } = chain;
          const {
            storage,
            subscriberId,
            cursor,
            pending,
            stagePublisherDeltas,
          } = yield* openBatchPublisher({ binding, publisher });
          let loseReply = false;
          const offers: (readonly ISelectionInput[])[] = [];
          const replies: (readonly unknown[])[] = [];
          const send = ({
            inputs,
            binding: offered,
          }: {
            inputs: readonly ISelectionInput[];
            binding: ISelectionBinding;
          }) =>
            Effect.gen(function* () {
              expect(offered).toEqual(binding);
              offers.push(inputs);
              const prefix = yield* chain.admitBatch(inputs);
              replies.push(prefix);
              if (loseReply) return yield* Effect.fail('lost committed prefix');
              return prefix;
            });
          const registry = (yield* openSelectionAlarms).recoveryRegistry;
          const connect = (recoveryRegistry: IRecoveryRegistry) =>
            makeSelectionFanoutQueue({
              db: storage.db,
              recoveryRegistry,
              ...(admitSelection === 'admitServiceSelection'
                ? { admitServiceSelection: send }
                : { admitAggregateSelection: send }),
            });
          let queue = connect(registry);
          expect(yield* queue.deliver(subscriberId)).toBe(0);
          expect(offers[0]).toEqual([
            {
              _tag: 'Initial',
              previousEndCommandId: null,
              sourceIndex: 0,
              changes,
            },
          ]);

          // Seed linked publisher payload at the queue seam. Every destination
          // command is allocated and retained by the real Chain admission code.

          // 1 — The publisher acknowledges only the prefix that fits.
          const deltas = linkedPublisherDeltas(resource, 72);
          for (const [from, to] of [
            [0, 55],
            [55, 72],
          ] as const) {
            yield* stagePublisherDeltas(deltas.slice(from, to));
            if (to === 55) {
              while (queue.due().length) yield* queue.deliver(subscriberId);
            }
          }
          expect(cursor()).toBe(55);
          expect(history()).toHaveLength(56);
          expect(yield* queue.deliver(subscriberId)).toBe(63);
          expect(offers.at(-1)).toEqual(deltas.slice(55, 71));
          const full = history();
          const assigned = assignments();
          expect(full).toHaveLength(64);
          expect(replies.at(-1)).toMatchObject(
            full.slice(56).map((row, i) => ({
              binding,
              id: row.id,
              sourceIndex: 56 + i,
              destinationIndex: 57 + i,
            })),
          );
          expect(new Set(full.map(row => row.id)).size).toBe(64);
          const outstanding = pending();
          expect(outstanding.map(row => row.sourceIndex)).toEqual(
            deltas.slice(63).map(row => row.sourceIndex),
          );
          const refused = yield* Effect.exit(queue.deliver(subscriberId));
          expect(Exit.findErrorOption(refused)).toMatchObject({
            value: {
              code: capacityError,
              extra: { retryable: true },
            },
          });
          expect(offers.at(-1)).toEqual(deltas.slice(63));
          expect(yield* admit({ input: deltas[62]! })).toMatchObject({
            id: full[63]?.id,
            destinationIndex: 64,
          });
          expect(history()).toEqual(full);
          expect(assignments()).toEqual(assigned);
          expect(cursor()).toBe(63);
          expect(pending()).toEqual(outstanding);

          // 2 — Reopening both stores preserves the unacknowledged prefix.
          loseReply = true;
          yield* acknowledgeCapacityPublication(chain, 4);
          const lost = yield* Effect.exit(queue.deliver(subscriberId));
          expect(Exit.findErrorOption(lost)).toMatchObject({
            value: 'lost committed prefix',
          });
          const lostAssignments = replies.at(-1);
          expect(lostAssignments).toHaveLength(4);
          const beforeReopen = history();
          const assignmentsBeforeReopen = assignments();
          yield* chain.reopen;
          yield* storage.reopen;
          queue = connect((yield* openSelectionAlarms).recoveryRegistry);
          expect(history()).toEqual(beforeReopen);
          expect(assignments()).toEqual(assignmentsBeforeReopen);
          expect(cursor()).toBe(63);
          expect(pending()).toEqual(outstanding);

          // 3 — The retry reuses the four assignments before finishing the batch.
          loseReply = false;
          yield* acknowledgeCapacityPublication(chain, 9);
          expect(yield* queue.deliver(subscriberId)).toBe(72);
          expect(offers.at(-1)).toEqual(deltas.slice(63));
          expect(replies.at(-1)?.slice(0, 4)).toEqual(lostAssignments);
          expect(history().slice(0, -5)).toEqual(beforeReopen.slice(5));
          expect(history().slice(-9)).toMatchObject(
            deltas.slice(63).map((input, i) => ({
              sourceIndex: input.sourceIndex,
              [index]: 65 + i,
              admittedAt: expect.any(Date),
              payload: { previousSourceIndex: input.previousSourceIndex },
            })),
          );
          expect(assignments()).toHaveLength(73);
          expect(cursor()).toBe(72);
          expect(pending()).toEqual([]);
          expect(queue.due()).toEqual([]);
        }),
    );
  },
);

// Simulate the VersionChain's publication acknowledgement only. Use each
// Chain's normal compaction policy; retries here reference uncompacted input.
function acknowledgeCapacityPublication(
  chain: Effect.Success<typeof openOrganization | typeof openUsers>,
  through: number,
) {
  return Effect.sync(() => {
    if (isOrganizationChain(chain)) {
      const table = aggregateChainDbConfig.schema.replaySubscribers;
      chain.store.db.transaction(tx => {
        tx.insert(table)
          .values({
            aggregateVersion: 1,
            acknowledgedAggregateIndex: through,
            initializationThroughIndex: 0,
            pendingBranchFloor: null,
            branchFrom: null,
            rebuildFrom: null,
          })
          .onConflictDoUpdate({
            target: table.aggregateVersion,
            set: { acknowledgedAggregateIndex: through },
          })
          .run();
        compactAggregateHistory(tx, [1]);
      });
    } else {
      const table = serviceChainDbConfig.schema.replaySubscribers;
      chain.store.db.transaction(tx => {
        tx.insert(table)
          .values({
            serviceVersion: 1,
            acknowledgedServiceIndex: through,
            initializationThroughIndex: 0,
            pendingBranchFloor: null,
            listed: true,
          })
          .onConflictDoUpdate({
            target: table.serviceVersion,
            set: { acknowledgedServiceIndex: through },
          })
          .run();
        compactServiceHistory(tx);
      });
    }
  });
}

it.effect(
  'keeps more than 64 selected Users commits pending without blocking Acme',
  () =>
    Effect.gen(function* () {
      const acme = yield* openOrganization;
      const beacon = yield* openOrganizationAt('beacon');
      const models: IAnyModels = profileService.models;
      const publisher = yield* openSelectionStorage(
        makeResourceDbConfig({
          models,
          otherTables: serviceVersionRepoDbConfig.tables,
        }),
      );
      const { materializationHead } = serviceVersionRepoDbConfig.schema;
      const { selections, subscriptions, pendingChanges } =
        selectionDbConfig.schema;
      const readIndex = (tx: ITx) =>
        tx.select().from(materializationHead).get()?.serviceIndex ?? 0;
      const state = () =>
        publisher.db
          .select()
          .from(subscriptions)
          .orderBy(subscriptions.subscriberId)
          .all();
      const pending = () =>
        publisher.db
          .select()
          .from(pendingChanges)
          .orderBy(pendingChanges.sourceIndex)
          .all();
      const registry = (yield* openSelectionAlarms).recoveryRegistry;
      let beaconOffline = true;
      const connect = (recoveryRegistry: IRecoveryRegistry) =>
        makeSelectionFanoutQueue({
          db: publisher.db,
          recoveryRegistry,
          admitServiceSelection: ({ binding, inputs }) => {
            if (binding.aggregateId === beacon.binding.aggregateId) {
              expect(binding).toEqual(beacon.binding);
              return beaconOffline
                ? Effect.fail('Beacon transport offline')
                : beacon.admitBatch(inputs);
            }
            expect(binding).toEqual(acme.binding);
            return acme.admitBatch(inputs);
          },
        });
      let queue = connect(registry);
      yield* enrollFixtureSelection(
        publisher.db,
        acme.binding,
        profileService,
        readIndex,
      );
      const acmeId = state()[0]!.subscriberId;
      expect(yield* queue.deliver(acmeId)).toBe(0);
      // Exercise the publisher VersionRepo in isolation. These positions stand
      // in for commands from its own Chain, whose capacity is a separate policy.
      for (let serviceIndex = 1; serviceIndex <= 78; serviceIndex++) {
        const organizationId = [5, 13, 78].includes(serviceIndex)
          ? 'acme'
          : serviceIndex === 8 || serviceIndex === 12 || serviceIndex >= 14
            ? 'beacon'
            : 'unrelated';
        const result = yield* materializeService(publisher.db, {
          key: acme.source,
          serviceRelease: profileService,
          mode: 'original',
          commitWithRecovery: identity,
          row: {
            serviceName: acme.source.serviceName,
            serviceVersion: acme.source.serviceVersion,
            origin: 'direct',
            commandName: 'saveProfile',
            contractVersion: 1,
            serviceIndex,
            id: `cmd_${serviceIndex}`,
            payload: JSON.stringify({
              organizationId,
              userId: organizationId,
              username: `name_${serviceIndex}`,
            }),
            outcome: null,
          },
        });
        expect(result?.outcome._tag).toBe('Success');
        if (serviceIndex === 5 || serviceIndex === 13) {
          expect(yield* queue.deliver(acmeId)).toBe(serviceIndex);
        }
        if (serviceIndex === 9) {
          yield* enrollFixtureSelection(
            publisher.db,
            beacon.binding,
            profileService,
            readIndex,
          );
          expect(state()[1]).toMatchObject({
            enrolledAt: 9,
            acknowledgedIndex: null,
          });
          expect(
            publisher.db
              .select()
              .from(selections)
              .orderBy(selections.aggregateId)
              .all(),
          ).toMatchObject([
            { aggregateId: 'acme', tip: 5 },
            { aggregateId: 'beacon', tip: 0 },
          ]);
        }
      }
      const beaconId = state()[1]!.subscriberId;
      const off = yield* Effect.exit(queue.deliver(beaconId));
      expect(Exit.findErrorOption(off)).toMatchObject({
        value: 'Beacon transport offline',
      });
      expect(yield* queue.deliver(acmeId)).toBe(78);
      expect(acme.history()).toMatchObject([
        { sourceIndex: 0 },
        { sourceIndex: 5, payload: { previousSourceIndex: 0 } },
        { sourceIndex: 13, payload: { previousSourceIndex: 5 } },
        { sourceIndex: 78, payload: { previousSourceIndex: 13 } },
      ]);
      expect(beacon.history()).toEqual([]);
      const retained = pending();
      expect(retained).toHaveLength(65);
      expect(new Set(retained.map(row => row.sourceIndex)).size).toBe(65);
      expect(retained[0]).toMatchObject({
        sourceIndex: 12,
        previousSourceIndex: 0,
      });
      expect(retained.at(-1)).toMatchObject({ sourceIndex: 77 });
      yield* publisher.reopen;
      expect(pending()).toEqual(retained);
      expect(state()).toMatchObject([
        { acknowledgedIndex: 78 },
        { enrolledAt: 9, acknowledgedIndex: null },
      ]);
      beaconOffline = false;
      queue = connect((yield* openSelectionAlarms).recoveryRegistry);
      expect(yield* queue.deliver(beaconId)).toBe(9);
      expect(yield* queue.deliver(beaconId)).toBe(28);
      expect(beacon.history().slice(0, 2)).toMatchObject([
        {
          sourceIndex: 9,
          payload: {
            rows: [
              expect.objectContaining({ id: 'pro_beacon', username: 'name_8' }),
            ],
          },
        },
        {
          sourceIndex: 12,
          payload: {
            previousSourceIndex: 9,
            upserted: [
              expect.objectContaining({
                id: 'pro_beacon',
                username: 'name_12',
              }),
            ],
          },
        },
      ]);
      expect(pending()).toEqual(retained.slice(16));
      expect(queue.due()).toEqual([beaconId]);
    }).pipe(
      Effect.provide(Layer.effectContext(organizationRuntime.contextEffect)),
    ),
);

function reply<A>(success: A) {
  return {
    result: { _tag: 'Success' as const, success },
    telemetry: { logs: [], spans: [], links: [] },
  };
}

const { managedRuntime: organizationRuntime } = makeConfig({
  system: profileSystem,
});
afterAll(() => organizationRuntime.dispose());

const page = { afterIndex: 0 };
const denied = { _tag: 'ActorAccessDenied' } as const;

function historyPage<A>(rows: readonly A[]) {
  return {
    getEvaluatedCommandPage: async ({
      afterIndex,
      maxIndex,
    }: {
      afterIndex: number;
      maxIndex?: number;
    }) =>
      reply({ rows: rows.slice(afterIndex, maxIndex), lastIndex: rows.length }),
    getRepoTableRows: () => Promise.reject(new Error('Unexpected table read')),
  };
}

// Copy committed VersionRepo output into its Archive before acknowledging publication.
// Reopen both SQLite images so the Chain can only recover compacted input from history.
const publishAggregate = Effect.fn(
  function* (chain: Effect.Success<typeof openOrganization>) {
    const { store, key } = chain;
    const { db } = store;
    const models: IAnyModels = organization.models;
    const openRepo = openSelectionStorage(
      makeResourceDbConfig({
        models,
        subscriptions: organization.subscriptions,
        otherTables: aggregateVersionRepoDbConfig.tables,
      }),
    );
    const repo = yield* openRepo;
    const release = {
      key: { ...key, aggregateVersion: 1 },
      aggregateRelease: organization,
      commitWithRecovery: identity,
    };
    const live = readReplayPage(db, page, key).pipe(
      Effect.provideService(AggregateVersionChains, localHistory),
    );
    expect(yield* live).toEqual({ rows: [], lastIndex: 0 });
    const [original] = chain.history();
    assert(original?.origin === 'direct');
    const result = yield* materializeAggregate(repo.db, {
      ...release,
      mode: 'original',
      row: { ...original, actorAccess: denied },
    });
    assert.isDefined(result);
    finalizeAggregate(db, [1], [result], key);
    const next = readDeliverableAggregateCommand(db);
    const finalized = yield* live;
    for (const { row } of finalized.rows.slice(1)) {
      yield* materializeAggregate(repo.db, {
        ...release,
        mode: 'replay',
        row,
        retainedCommand: null,
      });
    }

    const outbox =
      aggregateVersionRepoDbConfig.schema.aggregateVersionChainOutbox;
    const archive = yield* openSelectionStorage(
      aggregateVersionArchiveDbConfig,
    );
    archive.db
      .insert(aggregateVersionArchiveDbConfig.schema.commands)
      .values(repo.db.select().from(outbox).all())
      .run();
    db.transaction(tx => {
      tx.insert(aggregateChainDbConfig.schema.replaySubscribers)
        .values({
          aggregateVersion: 1,
          acknowledgedAggregateIndex: 3,
          initializationThroughIndex: 0,
          pendingBranchFloor: null,
          branchFrom: null,
          rebuildFrom: null,
        })
        .run();
      compactAggregateHistory(tx, [1]);
    });
    yield* store.reopen;
    yield* archive.reopen;
    const rows = readLocalAggregateHistoryPage(
      aggregateVersionArchiveDbConfig,
      archive.db,
      page,
      3,
    ).rows.map(({ row }) => row);
    const versions = Effect.provideService(AggregateVersionChains, {
      getRepo: () =>
        Effect.succeed({
          ...historyPage(rows),
          getEvaluatedCommand: async ({ aggregateIndex }) =>
            reply(rows[aggregateIndex - 1] ?? null),
        }),
    });
    const recovered = yield* readReplayPage(store.db, page, key).pipe(versions);
    expect(recovered).toStrictEqual(finalized);
    const restored = yield* openRepo;
    for (const { row, index } of recovered.rows) {
      yield* materializeAggregate(restored.db, {
        ...release,
        mode: 'replay',
        row,
        retainedCommand: rows[index - 1]!,
      });
    }
    const table = profile.drizzleSchema;
    expect(repo.db.select().from(table).all()).toHaveLength(1);
    expect(restored.db.select().from(table).all()).toEqual(
      repo.db.select().from(table).all(),
    );
    return {
      next,
      finalized,
      outcome: result.outcome,
      rows,
      retry: (input: ISelectionInput) =>
        admitServiceSelection({
          db: store.db,
          key,
          registered: chain.registered,
          commitWithRecovery: identity,
          delivery: { source: chain.source, binding: chain.binding, input },
        }).pipe(versions),
    };
  },
  Effect.provide(Layer.effectContext(organizationRuntime.contextEffect)),
);

const publishService = Effect.fn(
  function* (chain: Effect.Success<typeof openUsers>) {
    const { store, key } = chain;
    const { db } = store;
    const models: IAnyModels = usersV1.models;
    const openRepo = openSelectionStorage(
      makeResourceDbConfig({
        models,
        subscriptions: usersV1.subscriptions,
        otherTables: serviceVersionRepoDbConfig.tables,
      }),
    );
    const repo = yield* openRepo;
    const release = {
      key: { ...key, serviceVersion: 1 },
      serviceRelease: usersV1,
      commitWithRecovery: identity,
    };
    const live = readReplayCommandsPage(db, key, page).pipe(
      Effect.provideService(ServiceVersionChains, localHistory),
    );
    expect(yield* live).toEqual({ rows: [], lastIndex: 0 });
    const [original] = chain.history();
    assert(original?.origin === 'direct');
    const result = yield* materializeService(repo.db, {
      ...release,
      mode: 'original',
      row: { ...original, actorAccess: denied },
    });
    assert.isDefined(result);
    finalizeService(db, [1], [result], key);
    const next = readPendingServiceCommand(db);
    const finalized = yield* live;
    for (const { row } of finalized.rows.slice(1)) {
      yield* materializeService(repo.db, {
        ...release,
        mode: 'replay',
        row,
        retainedCommand: null,
      });
    }

    const outbox = serviceVersionRepoDbConfig.schema.serviceVersionChainOutbox;
    const archive = yield* openSelectionStorage(serviceVersionArchiveDbConfig);
    archive.db
      .insert(serviceVersionArchiveDbConfig.schema.commands)
      .values(repo.db.select().from(outbox).all())
      .run();
    db.transaction(tx => {
      tx.insert(serviceChainDbConfig.schema.replaySubscribers)
        .values({
          serviceVersion: 1,
          acknowledgedServiceIndex: 3,
          initializationThroughIndex: 0,
          pendingBranchFloor: null,
          listed: true,
        })
        .run();
      compactServiceHistory(tx);
    });
    yield* store.reopen;
    yield* archive.reopen;
    const rows = readServiceCommandPage({
      db: archive.db,
      ...page,
      maxIndex: 3,
    });
    const versions = Effect.provideService(ServiceVersionChains, {
      getRepo: () =>
        Effect.succeed({
          ...historyPage(rows),
          getEvaluatedCommand: async ({ serviceIndex }) =>
            reply(rows[serviceIndex - 1] ?? null),
        }),
    });
    const recovered = yield* readReplayCommandsPage(store.db, key, page).pipe(
      versions,
    );
    expect(recovered).toStrictEqual(finalized);
    const restored = yield* openRepo;
    for (const { row, index } of recovered.rows) {
      yield* materializeService(restored.db, {
        ...release,
        mode: 'replay',
        row,
        retainedCommand: rows[index - 1]!,
      });
    }
    const table = teamInvitationV1.drizzleSchema;
    expect(repo.db.select().from(table).all()).toHaveLength(1);
    expect(restored.db.select().from(table).all()).toEqual(
      repo.db.select().from(table).all(),
    );
    return {
      next,
      finalized,
      outcome: result.outcome,
      rows,
      retry: (input: ISelectionInput) =>
        admitAggregateSelection({
          db: store.db,
          key,
          registered: chain.registered,
          commitWithRecovery: identity,
          delivery: { source: chain.source, binding: chain.binding, input },
        }).pipe(versions),
    };
  },
  Effect.provide(Layer.effectContext(managedRuntime.contextEffect)),
);

function isOrganizationChain(
  chain: Effect.Success<typeof openOrganization | typeof openUsers>,
): chain is Effect.Success<typeof openOrganization> {
  return 'aggregateName' in chain.key;
}

describe.each([
  { name: 'AggregateChain', open: openOrganization },
  { name: 'ServiceChain', open: openUsers },
])('$name compaction', ({ open }) => {
  it.effect(
    'releases the private prefix after its original and recovers exact assignments after restart',
    () =>
      Effect.gen(function* () {
        const chain = yield* open;
        const { resource, history, admit, registered } = chain;
        const claims = { identity: { userId: 'alice' } };
        const { direct, publish } = isOrganizationChain(chain)
          ? {
              publish: publishAggregate(chain),
              direct: admitDirectAggregateCommandTx(chain.store.db, {
                key: chain.key,
                systemSpec: registered,
                command: {
                  origin: 'direct',
                  aggregateName: chain.key.aggregateName,
                  aggregateVersion: 1,
                  aggregateId: chain.key.aggregateId,
                  actorName: 'member',
                  actorVersion: 1,
                  claims,
                  commandName: 'sendMessage',
                  contractVersion: 1,
                  payload: JSON.stringify({
                    messageId: 'msg_one',
                    senderUserId: 'alice',
                    body: 'Hello',
                  }),
                },
              }),
            }
          : {
              publish: publishService(chain),
              direct: admitDirectServiceCommandTx(
                chain.store.db,
                {
                  key: chain.key,
                  command: {
                    origin: 'direct',
                    serviceName: chain.key.serviceName,
                    serviceVersion: 1,
                    actorName: 'account',
                    actorVersion: 1,
                    claims,
                    commandName: 'refreshInvitations',
                    contractVersion: 1,
                    payload: JSON.stringify({ userId: 'alice' }),
                  },
                },
                registered,
              ),
            };
        const delta = {
          ...add,
          changes: { upserted: [resource], deleted: [] },
        };
        const original = yield* direct;
        const start = yield* admit({ input: initial });
        const change = yield* admit({ input: delta });
        const later = yield* direct;
        const admitted = history();
        expect(admitted).toMatchObject([
          { id: original.id, outcome: null },
          { id: start.id, commandName: 'startSubscription' },
          { id: change.id, commandName: 'applySubscriptionDelta' },
          { id: later.id, outcome: null },
        ]);

        // The original's denial releases both updates and stops at the next
        // authored command. Only the VersionRepo publishes their local outcomes.
        const { next, finalized, outcome, rows, retry } = yield* publish;
        expect(next?.id).toBe(later.id);
        expect(finalized.lastIndex).toBe(3);
        expect(finalized.rows.map(({ row }) => row)).toStrictEqual([
          { ...original, outcome, actorAccess: denied },
          ...admitted.slice(1, 3),
        ]);
        expect(rows[2]?.operations).toHaveLength(1);
        const assigned = chain.assignments();
        expect(history()).toEqual([admitted[3]]);
        expect(yield* retry(initial)).toEqual(start);
        expect(yield* retry(delta)).toEqual(change);
        const conflict = yield* Effect.exit<unknown, unknown, never>(
          retry({ ...delta, changes }),
        );
        expect(Exit.findErrorOption(conflict)).toMatchObject({
          value: { code: 'selection-delta-conflict' },
        });
        expect(chain.assignments()).toEqual(assigned);
        expect(history()).toEqual([admitted[3]]);
      }),
  );
});
