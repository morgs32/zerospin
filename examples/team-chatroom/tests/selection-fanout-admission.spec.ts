import { describe, expect, it } from '@effect/vitest';
import { CommandSchema } from '@zerospin/core/contracts/CommandSchema';
import { makeCommandPayloadCodec } from '@zerospin/core/contracts/makeCommandPayloadCodec';
import { makeSqliteDrizzle } from '@zerospin/core/drizzle/make/makeSqliteDrizzle';
import { provisionDb } from '@zerospin/core/drizzle/provisionDb/provisionDb';
import type { IDbConfig } from '@zerospin/core/drizzle/types';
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
import { openMemory } from '../../../tests/support/openTestDb.ts';
import { system } from '../src/zerospin/system.ts';

/* oxlint-enable eslint/no-restricted-imports */
import { profileSpec } from './selectionFixtures.ts';

vi.mock('cloudflare:workers', () => ({ env: {} }));

const SQLITE_DESERIALIZE_FREEONCLOSE = 1;
const SQLITE_DESERIALIZE_RESIZEABLE = 2;

// Replace both the WASM instance and the connection, retaining only SQLite's image.
function openStorage<CONFIG extends IDbConfig>(config: CONFIG) {
  return Effect.gen(function* () {
    let client = yield* Effect.promise(openMemory);
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => client.sqlite3.close(client.db)),
    );
    const store = {
      db: makeSqliteDrizzle(client, config),
      reopen: Effect.promise(async () => {
        const bytes = client.sqlite3.serialize(client.db, 'main');
        const fresh = await openMemory();
        client.sqlite3.close(client.db);
        client = fresh;
        const result = client.sqlite3.deserialize(
          client.db,
          'main',
          bytes,
          bytes.length,
          bytes.length,
          SQLITE_DESERIALIZE_FREEONCLOSE | SQLITE_DESERIALIZE_RESIZEABLE,
        );
        if (result !== 0) throw new Error('Could not reopen Chain database');
        store.db = makeSqliteDrizzle(client, config);
      }),
    };
    yield* provisionDb({ db: store.db, definition: config.definition });
    return store;
  });
}

type IOffer = {
  input: ISelectionInput;
  binding?: ISelectionBinding;
  sourceSystemId?: string;
  commitWithRecovery?: IRecoveryRegistry['commitWithRecovery'];
};

const localHistory = {
  getRepo: () => Effect.die('unexpected compacted history'),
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
  const store = yield* openStorage(serviceChainDbConfig);
  const { commands, selectionAssignments } = serviceChainDbConfig.schema;
  return {
    binding,
    modelName: 'teamInvitation',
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
  const store = yield* openStorage(aggregateChainDbConfig);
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
    modelName: 'profile',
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

describe.each([
  { name: 'ServiceChain', open: openUsers },
  { name: 'AggregateChain', open: openOrganization },
])('$name selection admission', ({ open }) => {
  it.effect(
    'keeps the first assignment after a lost reply and admits the intervening delta once',
    () =>
      Effect.gen(function* () {
        const { admit, binding, history, modelName, covered } = yield* open;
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
        const first = yield* admit({ input: later });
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
          changes: { upserted: [], deleted: [{ modelName, id: 'one' }] },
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
    'admits 43 when 42 has not arrived and preserves it when 42 resumes',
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
        const first = yield* admit({ input: later });
        expect(first).toMatchObject({
          binding,
          sourceIndex: 43,
          destinationIndex: 1,
        });
        yield* Deferred.succeed(resume, undefined);
        expect(yield* Fiber.join(delayed)).toEqual(first);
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
          modelName,
          reopen,
          assignments,
          covered,
        } = yield* open;
        const zero = yield* admit({ input: { ...initial, sourceIndex: 0 } });
        expect(zero).toMatchObject({
          binding,
          sourceIndex: 0,
          destinationIndex: 1,
        });
        const delta = {
          _tag: 'Delta',
          sourceIndex: 40,
          previousSourceIndex: 0,
          changes: { upserted: [], deleted: [{ modelName, id: 'one' }] },
        } as const;
        const next = yield* admit({ input: delta });
        const retained = assignments();
        expect(retained).toMatchObject([
          { id: zero.id, sourceIndex: 0, destinationIndex: 1 },
          { id: next.id, sourceIndex: 40, destinationIndex: 2 },
        ]);
        yield* reopen;
        expect(yield* admit({ input: later })).toEqual(zero);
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
        ).toEqual({ binding, input: { ...initial, sourceIndex: 0 } });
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
        const wrongVersion = {
          modelName,
          id: 'one',
          version: 2,
          createdAt: new Date(0),
          updatedAt: new Date(0),
        };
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
                  deleted: [{ modelName: 'private', id: 'one' }],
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
            name: 'conflicting retry',
            offer: {
              input: {
                ...delta,
                changes: {
                  upserted: [],
                  deleted: [{ modelName, id: 'two' }],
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
