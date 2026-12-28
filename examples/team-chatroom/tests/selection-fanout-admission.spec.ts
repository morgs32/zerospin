import { describe, expect, it } from '@effect/vitest';
import { CommandSchema } from '@zerospin/core/contracts/CommandSchema';
import { makeCommandPayloadCodec } from '@zerospin/core/contracts/makeCommandPayloadCodec';
import { makeSqliteDrizzle } from '@zerospin/core/drizzle/make/makeSqliteDrizzle';
import { provisionDb } from '@zerospin/core/drizzle/provisionDb/provisionDb';
import type { ISelectionBinding } from '@zerospin/core/models/selectionBinding';
import {
  selectionCommandPayload,
  type ISelectionInput,
} from '@zerospin/core/models/selectionInput';
import { makeSystemSpec } from '@zerospin/sdk/server';
import { Deferred, Effect, Exit, Fiber, Schema } from 'effect';
import { identity } from 'effect/Function';

/* oxlint-disable eslint/no-restricted-imports -- Exercise production Chain admission and retained command reads. */
import { admitServiceSelection } from '../../../packages/system-worker/src/AggregateChain/admitServiceSelection.ts';
import { aggregateChainDbConfig } from '../../../packages/system-worker/src/AggregateChain/aggregateChainDbConfig.ts';
import { readAdmittedAggregateCommand } from '../../../packages/system-worker/src/AggregateChain/readAdmittedAggregateCommand.ts';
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

const storage = Effect.acquireRelease(Effect.promise(openMemory), client =>
  Effect.sync(() => client.sqlite3.close(client.db)),
);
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
    actorName: 'invitationDirectory',
    actorVersion: 1,
    namespace: 'teamInvitations',
  };
  const registered = makeSystemSpec({ system });
  const client = yield* storage;
  const open = () => makeSqliteDrizzle(client, serviceChainDbConfig);
  const db = open();
  yield* provisionDb({ db, definition: serviceChainDbConfig.definition });
  return {
    binding,
    modelName: 'teamInvitation',
    admit(
      input: ISelectionInput,
      offered: ISelectionBinding = binding,
      commitWithRecovery: IRecoveryRegistry['commitWithRecovery'] = identity,
    ) {
      return admitAggregateSelection({
        db: open(),
        key,
        registered,
        commitWithRecovery,
        delivery: { source, binding: offered, input },
      }).pipe(Effect.provideService(ServiceVersionChains, localHistory));
    },
    history: () =>
      db
        .select()
        .from(serviceChainDbConfig.schema.commands)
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
  const client = yield* storage;
  const open = () => makeSqliteDrizzle(client, aggregateChainDbConfig);
  const db = open();
  yield* provisionDb({ db, definition: aggregateChainDbConfig.definition });
  db.insert(aggregateChainDbConfig.schema.commandProgress)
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
    admit(
      input: ISelectionInput,
      offered: ISelectionBinding = binding,
      commitWithRecovery: IRecoveryRegistry['commitWithRecovery'] = identity,
    ) {
      return admitServiceSelection({
        db: open(),
        key,
        registered: profileSpec,
        commitWithRecovery,
        delivery: { source, binding: offered, input },
      }).pipe(Effect.provideService(AggregateVersionChains, localHistory));
    },
    history: () =>
      db
        .select()
        .from(aggregateChainDbConfig.schema.commands)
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
        const { admit, binding, history, modelName } = yield* open;
        const first = yield* admit(initial);
        expect(first).toMatchObject({
          binding,
          sourceIndex: 42,
          destinationIndex: 1,
        });
        expect(yield* admit(later)).toEqual(first);
        const delta = {
          _tag: 'Delta',
          sourceIndex: 43,
          previousSourceIndex: 42,
          changes: { upserted: [], deleted: [{ modelName, id: 'one' }] },
        } as const;
        const next = yield* admit(delta);
        expect(next).toMatchObject({
          binding,
          sourceIndex: 43,
          destinationIndex: 2,
        });
        expect(yield* admit(delta)).toEqual(next);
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
          admit(initial, binding, transaction =>
            Deferred.succeed(paused, undefined).pipe(
              Effect.andThen(Deferred.await(resume)),
              Effect.andThen(transaction),
            ),
          ),
        );
        yield* Deferred.await(paused);
        const first = yield* admit(later);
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
        const { admit, binding, history, modelName } = yield* open;
        const zero = yield* admit({ ...initial, sourceIndex: 0 });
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
        const next = yield* admit(delta);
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
        for (const { input, offered, code } of [
          {
            input: initial,
            offered: { ...binding, aggregateId: 'beacon' },
            code: 'selection-binding-mismatch',
          },
          {
            input: delta,
            offered: { ...binding, namespace: 'other' },
            code: 'selection-binding-mismatch',
          },
          {
            input: {
              ...delta,
              sourceIndex: 42,
              previousSourceIndex: 40,
              changes: {
                upserted: [],
                deleted: [{ modelName: 'private', id: 'one' }],
              },
            },
            offered: binding,
            code: 'selection-binding-mismatch',
          },
          {
            input: { ...delta, sourceIndex: 42, previousSourceIndex: 41 },
            offered: binding,
            code: 'selection-predecessor-mismatch',
          },
          {
            input: {
              ...delta,
              changes: { upserted: [], deleted: [{ modelName, id: 'two' }] },
            },
            offered: binding,
            code: 'selection-delta-conflict',
          },
        ]) {
          const refusal = yield* Effect.exit(admit(input, offered));
          expect(Exit.findErrorOption(refusal)).toMatchObject({
            value: { code },
          });
          expect(history()).toEqual(before);
        }
        expect(yield* admit(later)).toEqual(zero);
        expect(
          yield* admit({ ...delta, sourceIndex: 42, previousSourceIndex: 40 }),
        ).toMatchObject({
          binding,
          sourceIndex: 42,
          destinationIndex: 3,
        });
      }),
  );
});
