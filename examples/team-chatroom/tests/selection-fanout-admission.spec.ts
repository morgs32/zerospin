import { describe, expect, it } from '@effect/vitest';
import { CommandSchema } from '@zerospin/core/contracts/CommandSchema';
import { makeCommandPayloadCodec } from '@zerospin/core/contracts/makeCommandPayloadCodec';
import type { ISelectionBinding } from '@zerospin/core/models/selectionBinding';
import {
  selectionCommandPayload,
  type ISelectionInput,
} from '@zerospin/core/models/selectionInput';
import { makeSystemSpec } from '@zerospin/sdk/server';
import { Deferred, Effect, Exit, Fiber, Schema } from 'effect';
import { identity } from 'effect/Function';
import { vi } from 'vitest';

/* oxlint-disable eslint/no-restricted-imports -- Exercise production Chain admission and retained command reads. */
import { admitServiceSelection } from '../../../packages/system-worker/src/AggregateChain/admitServiceSelection.ts';
import { aggregateChainDbConfig } from '../../../packages/system-worker/src/AggregateChain/aggregateChainDbConfig.ts';
import { readAdmittedAggregateCommand } from '../../../packages/system-worker/src/AggregateChain/readAdmittedAggregateCommand.ts';
import { readSelectionAssignments } from '../../../packages/system-worker/src/commandOperations/selectionAssignments.ts';
import type { IRecoveryRegistry } from '../../../packages/system-worker/src/makeRecoveryRegistry/makeRecoveryRegistry.ts';
import { AggregateVersionChains } from '../../../packages/system-worker/src/repoServices/AggregateVersionChains.ts';
import { ServiceVersionChains } from '../../../packages/system-worker/src/repoServices/ServiceVersionChains.ts';
import { admitAggregateSelection } from '../../../packages/system-worker/src/ServiceChain/admitAggregateSelection.ts';
import { readServiceCommandOccurrence } from '../../../packages/system-worker/src/ServiceChain/readServiceCommandOccurrence.ts';
import { serviceChainDbConfig } from '../../../packages/system-worker/src/ServiceChain/serviceChainDbConfig.ts';
import { system } from '../src/zerospin/system.ts';

/* oxlint-enable eslint/no-restricted-imports */
import { openSelectionStorage } from './selection/openSelectionStorage.ts';
import { profileSpec } from './selectionFixtures.ts';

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
  responseActionId: null,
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
    namespace: 'teamInvitations',
  };
  const registered = makeSystemSpec({ system });
  const store = yield* openSelectionStorage(serviceChainDbConfig);
  const { commands, selectionAssignments } = serviceChainDbConfig.schema;
  return {
    binding,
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
    actorName: 'memberProfiles',
    actorVersion: 1,
    namespace: 'members',
  };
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
      readSelectionAssignments({ db: store.db, binding: requested, through }),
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
        registered: profileSpec,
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

it.effect(
  'ServiceChain rejects incomplete or misaddressed Team changes before admission',
  () =>
    Effect.gen(function* () {
      const { admit, history, assignments } = yield* openUsers;
      yield* admit({ input: initial });
      const before = history();
      const retained = assignments();
      const { responseActionId: _omitted, ...incomplete } = invitation;
      for (const { name, upserted = [], deleted = [] } of [
        { name: 'missing nullable attribute', upserted: [incomplete] },
        {
          name: 'null required attribute',
          upserted: [{ ...invitation, requestedByUserId: null }],
        },
        {
          name: 'undeclared attribute',
          upserted: [{ ...invitation, private: true }],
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

it.effect('ServiceChain recovers only the exact Team enrollment snapshot', () =>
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
      { name: 'different position', input: { ...baseline, sourceIndex: 43 } },
      {
        name: 'different content',
        input: { ...baseline, changes: { upserted: [revoked], deleted: [] } },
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

describe.each([
  { name: 'ServiceChain', open: openUsers, retry: initial },
  { name: 'AggregateChain', open: openOrganization, retry: later },
])('$name selection admission', ({ open, retry }) => {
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
        expect(covered(41)).toEqual([
          { id: first.id, sourceIndex: 42, destinationIndex: 1 },
        ]);
        expect(covered(43)).toEqual([
          { id: first.id, sourceIndex: 42, destinationIndex: 1 },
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
