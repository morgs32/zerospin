import { describe, expect, it } from '@effect/vitest';
import { primitives } from '@zerospin/shapes';
import { sql } from 'drizzle-orm';
import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Schema from 'effect/Schema';

import { openTestDb } from '../../../tests/support/openTestDb.ts';
import { makeActor } from '../src/actor/makeActor.ts';
import { defineAggregate } from '../src/aggregate/defineAggregate.ts';
import {
  makeAggregate,
  upgradeAggregate,
} from '../src/aggregate/make/makeAggregate.ts';
import { defineAggregateActor } from '../src/aggregateActor/defineAggregateActor.ts';
import { applyAdmittedSubscriptionTx } from '../src/contracts/applyAdmittedSubscriptionTx.ts';
import { applyOperationTx } from '../src/contracts/applyOperationTx.ts';
import { evaluatePreparedContract } from '../src/contracts/make/constructContractRelease.ts';
import { makeContractReadDb } from '../src/contracts/make/makeContractReadDb.ts';
import { prepareAggregateInvocation } from '../src/contracts/prepare/prepareAggregateInvocation.ts';
import { prepareServiceInvocation } from '../src/contracts/prepare/prepareServiceInvocation.ts';
import {
  AdmittedAggregateSubscriptionCommandSchema,
  AdmittedServiceSubscriptionCommandSchema,
  decodeAggregateSubscriptionCommand as decodeAggregate,
  decodeServiceSubscriptionCommand as decodeService,
} from '../src/contracts/subscriptionCommand.ts';
import type { IAnyOperation, IContractOutput } from '../src/contracts/types.ts';
import { makeTx } from '../src/drizzle/make/makeTx.ts';
import { defineModel } from '../src/models/defineModel.ts';
import { makeModel } from '../src/models/make/makeModel.ts';
import { makeQueryDbVersion } from '../src/models/make/makeQueryDbVersion.ts';
import {
  makeAggregatePublisherSubscriptionContracts,
  makeServicePublisherSubscriptionContracts,
} from '../src/models/makeSubscriptionContracts.ts';
import type { IAnyModels } from '../src/models/types.ts';
import { defineService } from '../src/service/defineService.ts';
import { makeService } from '../src/service/make/makeService.ts';
import { defineServiceActor } from '../src/serviceActor/defineServiceActor.ts';
import { makeSystem } from '../src/system/make/makeSystem/makeSystem.ts';
import { makeSystemSpec } from '../src/system/make/makeSystemSpec.ts';
import { SystemSpecBodySchema } from '../src/system/SystemSpecSchema.ts';

it('preserves exact publisher pins and scoped private contracts in portable declarations', () => {
  const users = makeService({
    definition: service,
    version: 7,
    models: { ...exposedModels, note },
    actors: { profiles: servicePublisher, notes: notesPublisher },
  });
  const team = makeAggregate({
    definition: aggregate,
    version: 1,
    models: {},
    actors: {},
    subscriptions: {
      profiles: { service, version: 7, actor: servicePublisher },
      notes: { service, version: 7, actor: notesPublisher },
    },
  });
  const system = makeSystem({
    name: 'private-subscriptions',
    services: { users: { releases: { 7: users } } },
    aggregates: { team: { releases: { 1: team } } },
  });
  const native = team.subscriptions;
  expect(native.profiles.actor).toBe(users.actors.profiles);
  expect(native.notes.actor).toBe(users.actors.notes);
  expect(native.profiles.contracts.startSubscription).not.toBe(
    native.notes.contracts.startSubscription,
  );
  const decode = Schema.decodeUnknownSync(SystemSpecBodySchema);
  const portable = decode(makeSystemSpec({ system }));
  const subscriptions = portable.aggregates.team!.releases[1]!.subscriptions!;
  expect(subscriptions.profiles).toMatchObject({
    serviceName: 'users',
    serviceVersion: 7,
    actorName: 'profiles',
    actorVersion: 5,
    contracts: {
      startSubscription: { commandName: 'startSubscription', version: 1 },
      applySubscriptionDelta: {
        commandName: 'applySubscriptionDelta',
        version: 1,
      },
      endSubscription: { commandName: 'endSubscription', version: 1 },
    },
  });
  expect(
    Object.keys(subscriptions.profiles!.contracts.startSubscription.models),
  ).toEqual(['badge', 'profile']);
  expect(
    Object.keys(subscriptions.notes!.contracts.startSubscription.models),
  ).toEqual(['note']);
  expect(portable.aggregates.team!.releases[1]!.contracts).not.toHaveProperty(
    'startSubscription',
  );
});
const profile = makeModel({
  definition: defineModel({ name: 'profile', abbreviation: 'prf' }),
  version: 2,
  attributes: { label: primitives.text() },
  indexes: [],
});
const badge = makeModel({
  definition: defineModel({ name: 'badge', abbreviation: 'bdg' }),
  version: 3,
  attributes: { label: primitives.text() },
  indexes: [],
});
const note = makeModel({
  definition: defineModel({ name: 'note', abbreviation: 'nte' }),
  version: 1,
  attributes: {
    recordedAt: primitives.date(),
    content: primitives.json({
      schema: Schema.Struct({ text: Schema.String }),
    }),
  },
  indexes: [],
});
const exposedModels = { profile, badge };
const query = makeQueryDbVersion({ models: exposedModels });
const service = defineService({ name: 'users' });
const aggregate = defineAggregate({ name: 'team' });
const servicePublisher = makeActor({
  definition: defineServiceActor({ name: 'profiles' }),
  version: 5,
  db: query,
  exposedModels,
  selections: {
    profile: query.findMany(profile),
    badge: query.findMany(badge),
  },
  subscribable: true,
});
const aggregatePublisher = makeActor({
  definition: defineAggregateActor({ name: 'profiles' }),
  version: 5,
  db: query,
  exposedModels,
  selections: {
    profile: query.findMany(profile),
    badge: query.findMany(badge),
  },
  subscribable: true,
});
const notesQuery = makeQueryDbVersion({ models: { note } });
const notesPublisher = makeActor({
  definition: defineServiceActor({ name: 'notes' }),
  version: 1,
  db: notesQuery,
  exposedModels: { note },
  selections: { note: notesQuery.findMany(note) },
  subscribable: true,
});

const serviceScope = {
  origin: 'subscription',
  publisherName: 'users',
  publisherVersion: 7,
  contractVersion: 1,
  aggregateId: 'consumer',
} as const;
const aggregateScope = {
  origin: 'subscription',
  publisherName: 'team',
  publisherVersion: 8,
  contractVersion: 1,
} as const;
const createdAt = '2026-01-01T00:00:00.000Z';
const updatedAt = '2026-02-01T00:00:00.000Z';
const appliedAt = new Date('2026-03-01T00:00:00.000Z');
const alice = {
  id: 'prf_alice',
  modelName: 'profile',
  version: 2,
  label: 'Alice',
  createdAt,
  updatedAt,
};
const gold = {
  id: 'bdg_gold',
  modelName: 'badge',
  version: 3,
  label: 'Gold',
  createdAt,
  updatedAt,
};
const memo = {
  id: 'nte_memo',
  modelName: 'note',
  version: 1,
  content: '{"text":"Memo"}',
  recordedAt: '2026-02-10T00:00:00.000Z',
  createdAt,
  updatedAt,
};

function isModelOperation(
  operation: IContractOutput,
): operation is IAnyOperation {
  return (
    operation.operationName !== 'command' &&
    operation.operationName !== 'external'
  );
}
const apply = makeTx('applySubscriptionOperations')(function* (
  tx,
  operations: readonly IContractOutput[],
) {
  for (const operation of operations) {
    if (!isModelOperation(operation)) {
      throw new Error('Expected only model operations');
    }
    yield* applyOperationTx({ tx, operation, appliedAt });
  }
});
const emptyContext = Effect.provideContext(
  Context.makeUnsafe<unknown>(new Map()),
);

describe('admitted subscription input', () => {
  const common = {
    id: 'cmd_start',
    admittedAt: '2026-01-01T00:00:00.000Z',
    commandName: 'startSubscription',
    sourceIndex: 0,
  };
  it('round-trips both Chain positions without an original release or outcome', () => {
    const aggregate = {
      ...serviceScope,
      ...common,
      aggregateName: 'team',
      aggregateIndex: 7,
      payload: { subscription: 'profiles', rows: [alice] },
    };
    const service = {
      ...aggregateScope,
      ...common,
      serviceName: 'users',
      serviceIndex: 9,
      payload: {
        subscription: 'profiles',
        rows: [alice],
        sourceAggregateId: 'red',
      },
    };
    for (const [input, schema] of [
      [aggregate, AdmittedAggregateSubscriptionCommandSchema],
      [service, AdmittedServiceSubscriptionCommandSchema],
    ] as const) {
      const codec = Schema.Union([
        AdmittedAggregateSubscriptionCommandSchema,
        AdmittedServiceSubscriptionCommandSchema,
      ]);
      const decode = Schema.decodeUnknownSync(schema, {
        onExcessProperty: 'error',
      });
      expect(Schema.encodeSync(codec)(decode(input))).toEqual(input);
      expect(() => decode({ ...input, outcome: null })).toThrow();
      expect(() => decode({ ...input, kind: 'system' })).toThrow();
      expect(() => decode({ ...input, aggregateVersion: 1 })).toThrow();
      expect(() => decode({ ...input, serviceVersion: 1 })).toThrow();
    }
  });
});

it.effect(
  'applies admitted updates independently and ends only the named scope',
  () =>
    Effect.gen(function* () {
      const first = makeAggregate({
        definition: aggregate,
        version: 1,
        actors: {},
        models: {},
        subscriptions: {
          profiles: { service, version: 7, actor: servicePublisher },
          notes: { service, version: 7, actor: notesPublisher },
        },
      });
      const second = upgradeAggregate({ branchFrom: first, version: 2 });
      const stalled = yield* openTestDb<IAnyModels>({ ...exposedModels, note });
      const healthy = yield* openTestDb<IAnyModels>({ ...exposedModels, note });
      const decode = Schema.decodeUnknownSync(
        AdmittedAggregateSubscriptionCommandSchema,
        {
          onExcessProperty: 'error',
        },
      );
      const metadata = {
        ...serviceScope,
        aggregateName: 'team',
        admittedAt: updatedAt,
      };
      const start = decode({
        ...metadata,
        id: 'cmd_start',
        aggregateIndex: 1,
        commandName: 'startSubscription',
        sourceIndex: 0,
        payload: { subscription: 'profiles', rows: [] },
      });
      const delta = decode({
        ...metadata,
        id: 'cmd_delta',
        aggregateIndex: 2,
        commandName: 'applySubscriptionDelta',
        sourceIndex: 4,
        payload: {
          subscription: 'profiles',
          previousSourceIndex: 0,
          upserted: [alice, gold],
          deleted: [],
        },
      });
      const applyAtRelease = makeTx('test.applyAdmittedSubscription')(
        function* (
          tx,
          release: typeof first | typeof second,
          command: typeof AdmittedAggregateSubscriptionCommandSchema.Type,
        ) {
          return yield* applyAdmittedSubscriptionTx({
            tx,
            release,
            command,
            aggregateId: 'consumer',
          });
        },
      );

      yield* applyAtRelease(stalled.db, first, start).pipe(emptyContext);
      yield* applyAtRelease(healthy.db, second, start).pipe(emptyContext);
      stalled.db
        .run(sql`CREATE TRIGGER fail_badge_after_profile BEFORE INSERT ON badge
      WHEN EXISTS (SELECT 1 FROM profile WHERE id = 'prf_alice')
      BEGIN SELECT RAISE(ABORT, 'UNIQUE constraint failed: badge.id'); END`);
      const exit = yield* applyAtRelease(stalled.db, first, delta).pipe(
        emptyContext,
        Effect.exit,
      );
      expect(Exit.findErrorOption(exit)).toMatchObject({
        value: { code: 'operation-unique-conflict' },
      });
      expect(yield* stalled.readDb.findMany(profile)).toEqual([]);
      expect(yield* stalled.readDb.findMany(badge)).toEqual([]);
      expect(
        yield* applyAtRelease(healthy.db, second, delta).pipe(emptyContext),
      ).toMatchObject([
        { modelName: 'profile', resourceId: alice.id, operationName: 'create' },
        { modelName: 'badge', resourceId: gold.id, operationName: 'create' },
      ]);
      const startNotes = decode({
        ...metadata,
        id: 'cmd_notes',
        aggregateIndex: 3,
        commandName: 'startSubscription',
        sourceIndex: 0,
        payload: { subscription: 'notes', rows: [memo] },
      });
      yield* applyAtRelease(healthy.db, second, startNotes).pipe(emptyContext);
      const end = decode({
        ...metadata,
        id: 'cmd_end',
        aggregateIndex: 4,
        commandName: 'endSubscription',
        sourceIndex: 4,
        payload: { subscription: 'profiles' },
      });
      yield* applyAtRelease(healthy.db, second, end).pipe(emptyContext);
      expect(yield* healthy.readDb.findMany(profile)).toEqual([]);
      expect(yield* healthy.readDb.findMany(badge)).toEqual([]);
      expect(yield* healthy.readDb.findMany(note)).toMatchObject([
        { id: memo.id },
      ]);
    }),
);

describe('private subscription contracts', () => {
  it.effect('applies scoped Service starts and deltas to an Aggregate', () =>
    Effect.gen(function* () {
      const { db, readDb } = yield* openTestDb<IAnyModels>({
        ...exposedModels,
        note,
      });
      const profiles = makeServicePublisherSubscriptionContracts('profiles', {
        service,
        version: 7,
        actor: servicePublisher,
      });
      const notes = makeServicePublisherSubscriptionContracts('notes', {
        service,
        version: 7,
        actor: notesPublisher,
      });
      for (const name of [
        'startSubscription',
        'applySubscriptionDelta',
        'endSubscription',
      ] as const) {
        expect(profiles[name]).not.toBe(notes[name]);
        expect(profiles[name]).toMatchObject({ version: 1, commandName: name });
        expect(notes[name]).toMatchObject({ version: 1, commandName: name });
        expect(Object.keys(profiles[name].models)).toEqual([
          'profile',
          'badge',
        ]);
        expect(Object.keys(notes[name].models)).toEqual(['note']);
      }

      const startNotes = yield* prepareAggregateInvocation({
        contract: notes.startSubscription,
        command: decodeAggregate({
          ...serviceScope,
          commandName: 'startSubscription',
          sourceIndex: 0,
          payload: { subscription: 'notes', rows: [memo] },
        }),
      });
      yield* apply(
        db,
        (yield* evaluatePreparedContract(startNotes, readDb).pipe(emptyContext))
          .operations,
      );
      const baseline = yield* prepareAggregateInvocation({
        contract: profiles.startSubscription,
        command: decodeAggregate({
          ...serviceScope,
          commandName: 'startSubscription',
          sourceIndex: 2,
          payload: { subscription: 'profiles', rows: [alice, gold] },
        }),
      });
      yield* apply(
        db,
        (yield* evaluatePreparedContract(baseline, readDb).pipe(emptyContext))
          .operations,
      );
      expect(yield* readDb.findMany(profile)).toEqual([
        {
          id: 'prf_alice',
          label: 'Alice',
          createdAt: new Date(createdAt),
          updatedAt: new Date(updatedAt),
        },
      ]);

      const replacement = yield* prepareAggregateInvocation({
        contract: profiles.startSubscription,
        command: decodeAggregate({
          ...serviceScope,
          commandName: 'startSubscription',
          sourceIndex: 3,
          payload: {
            subscription: 'profiles',
            rows: [{ ...alice, label: 'Updated' }],
          },
        }),
      });
      yield* apply(
        db,
        (yield* evaluatePreparedContract(replacement, readDb).pipe(
          emptyContext,
        )).operations,
      );
      expect(yield* readDb.findMany(profile)).toMatchObject([
        { id: 'prf_alice', label: 'Updated' },
      ]);
      expect(yield* readDb.findMany(badge)).toEqual([]);

      const delta = yield* prepareAggregateInvocation({
        contract: profiles.applySubscriptionDelta,
        command: decodeAggregate({
          ...serviceScope,
          commandName: 'applySubscriptionDelta',
          sourceIndex: 9,
          payload: {
            subscription: 'profiles',
            previousSourceIndex: 3,
            upserted: [gold],
            deleted: [{ modelName: 'profile', id: alice.id }],
          },
        }),
      });
      yield* apply(
        db,
        (yield* evaluatePreparedContract(delta, readDb).pipe(emptyContext))
          .operations,
      );
      expect(yield* readDb.findMany(profile)).toEqual([]);
      expect(yield* readDb.findMany(badge)).toMatchObject([
        { id: 'bdg_gold', label: 'Gold' },
      ]);
      expect(yield* readDb.findMany(note)).toMatchObject([
        {
          id: 'nte_memo',
          content: { text: 'Memo' },
          recordedAt: new Date('2026-02-10T00:00:00.000Z'),
        },
      ]);

      const empty = yield* prepareAggregateInvocation({
        contract: profiles.startSubscription,
        command: decodeAggregate({
          ...serviceScope,
          commandName: 'startSubscription',
          sourceIndex: 10,
          payload: { subscription: 'profiles', rows: [] },
        }),
      });
      yield* apply(
        db,
        (yield* evaluatePreparedContract(empty, readDb).pipe(emptyContext))
          .operations,
      );
      expect(yield* readDb.findMany(badge)).toEqual([]);

      yield* apply(
        db,
        (yield* evaluatePreparedContract(baseline, readDb).pipe(emptyContext))
          .operations,
      );
      const end = yield* prepareAggregateInvocation({
        contract: profiles.endSubscription,
        command: decodeAggregate({
          ...serviceScope,
          commandName: 'endSubscription',
          sourceIndex: 11,
          payload: { subscription: 'profiles' },
        }),
      });
      yield* apply(
        db,
        (yield* evaluatePreparedContract(end, readDb).pipe(emptyContext))
          .operations,
      );
      expect(yield* readDb.findMany(profile)).toEqual([]);
      expect(yield* readDb.findMany(badge)).toEqual([]);
      expect(yield* readDb.findMany(note)).toMatchObject([{ id: 'nte_memo' }]);
    }),
  );
});

describe('Aggregate publisher subscription contracts', () => {
  it.effect(
    'isolates identical original IDs through start, delta and end',
    () =>
      Effect.gen(function* () {
        const { db } = yield* openTestDb<IAnyModels>(exposedModels);
        const readDb = makeContractReadDb<IAnyModels>({
          db,
          models: exposedModels,
          aggregateModels: exposedModels,
        });
        const contracts = makeAggregatePublisherSubscriptionContracts(
          'profiles',
          { aggregate, version: 8, actor: aggregatePublisher },
        );
        for (const sourceAggregateId of ['red', 'blue']) {
          const start = yield* prepareServiceInvocation({
            contract: contracts.startSubscription,
            command: decodeService({
              ...aggregateScope,
              commandName: 'startSubscription',
              sourceIndex: 0,
              payload: {
                subscription: 'profiles',
                sourceAggregateId,
                rows: [alice],
              },
            }),
          });
          yield* apply(
            db,
            (yield* evaluatePreparedContract(start, readDb).pipe(emptyContext))
              .operations,
          );
        }
        const delta = yield* prepareServiceInvocation({
          contract: contracts.applySubscriptionDelta,
          command: decodeService({
            ...aggregateScope,
            commandName: 'applySubscriptionDelta',
            sourceIndex: 4,
            payload: {
              subscription: 'profiles',
              sourceAggregateId: 'red',
              previousSourceIndex: 0,
              upserted: [{ ...alice, label: 'Red Alice' }, gold],
              deleted: [],
            },
          }),
        });
        const output = yield* evaluatePreparedContract(delta, readDb).pipe(
          emptyContext,
        );
        expect(output.operations).toMatchObject([
          { operationName: 'update', modelVersion: 2 },
          { operationName: 'create', modelVersion: 3 },
        ]);
        yield* apply(db, output.operations);
        expect(yield* readDb.findMany(profile)).toEqual(
          expect.arrayContaining([
            {
              aggregateId: 'red',
              resource: {
                ...alice,
                label: 'Red Alice',
                createdAt: new Date(createdAt),
                updatedAt: new Date(updatedAt),
              },
            },
            {
              aggregateId: 'blue',
              resource: {
                ...alice,
                createdAt: new Date(createdAt),
                updatedAt: new Date(updatedAt),
              },
            },
          ]),
        );

        const end = yield* prepareServiceInvocation({
          contract: contracts.endSubscription,
          command: decodeService({
            ...aggregateScope,
            commandName: 'endSubscription',
            sourceIndex: 4,
            payload: { subscription: 'profiles', sourceAggregateId: 'red' },
          }),
        });
        yield* apply(
          db,
          (yield* evaluatePreparedContract(
            {
              ...end,
              payload: { subscription: 'profiles', sourceAggregateId: 'blue' },
            },
            readDb,
          ).pipe(emptyContext)).operations,
        );
        expect(yield* readDb.findMany(badge)).toEqual([]);
        expect(yield* readDb.findMany(profile)).toEqual([
          {
            aggregateId: 'blue',
            resource: {
              ...alice,
              createdAt: new Date(createdAt),
              updatedAt: new Date(updatedAt),
            },
          },
        ]);

        const release = makeService({
          definition: service,
          version: 1,
          models: {},
          subscriptions: {
            profiles: { aggregate, version: 8, actor: aggregatePublisher },
          },
        });
        const blueEnd = Schema.decodeUnknownSync(
          AdmittedServiceSubscriptionCommandSchema,
          {
            onExcessProperty: 'error',
          },
        )({
          ...aggregateScope,
          id: 'cmd_end_blue',
          admittedAt: updatedAt,
          serviceName: 'users',
          serviceIndex: 5,
          commandName: 'endSubscription',
          sourceIndex: 4,
          payload: { subscription: 'profiles', sourceAggregateId: 'blue' },
        });
        const finish = makeTx('test.applyServiceSubscriptionEnd')(
          function* (tx) {
            return yield* applyAdmittedSubscriptionTx({
              tx,
              release,
              command: blueEnd,
              aggregateId: undefined,
            });
          },
        );
        expect(yield* finish(db).pipe(emptyContext)).toMatchObject([
          { modelName: 'profile', operationName: 'delete' },
        ]);
        expect(yield* readDb.findMany(profile)).toEqual([]);
      }),
  );
});

describe('subscription refusals', () => {
  it('rejects duplicate model and resource IDs in start snapshots in both directions', () => {
    const snapshot = {
      commandName: 'startSubscription',
      sourceIndex: 4,
      payload: {
        subscription: 'profiles',
        rows: [alice, { ...alice, label: 'Duplicate' }],
      },
    };
    expect(() => decodeAggregate({ ...serviceScope, ...snapshot })).toThrow(
      'Duplicate model and resource ID in snapshot',
    );
    expect(() =>
      decodeService({
        ...aggregateScope,
        ...snapshot,
        payload: { ...snapshot.payload, sourceAggregateId: 'red' },
      }),
    ).toThrow('Duplicate model and resource ID in snapshot');
  });

  it('checks the canonical envelope and source positions', () => {
    const payload = {
      subscription: 'profiles',
      previousSourceIndex: 2,
      upserted: [],
      deleted: [],
    };
    const command = {
      ...serviceScope,
      commandName: 'applySubscriptionDelta',
      sourceIndex: 4,
      payload,
    };
    expect(decodeAggregate(command)).toEqual(command);
    for (const invalid of [
      { ...command, kind: 'system' },
      { ...command, binding: {} },
      { ...command, input: {} },
      { ...command, sourceIndex: 2 },
      { ...command, sourceIndex: 1 },
      { ...command, payload: { ...payload, sourceIndex: 4 } },
      {
        ...command,
        payload: {
          ...payload,
          upserted: [alice],
          deleted: [{ modelName: 'profile', id: alice.id }],
        },
      },
      { ...command, payload: { ...payload, upserted: [alice, alice] } },
      { ...command, payload: { ...payload, sourceAggregateId: 'red' } },
      {
        ...command,
        payload: { ...payload, upserted: [{ ...alice, createdAt: 'invalid' }] },
      },
    ]) {
      expect(() => decodeAggregate(invalid)).toThrow();
    }
    const aggregateEnd = {
      ...aggregateScope,
      commandName: 'endSubscription',
      sourceIndex: 4,
    };
    expect(() =>
      decodeService({ ...aggregateEnd, payload: { subscription: 'profiles' } }),
    ).toThrow();
    expect(() =>
      decodeService({
        ...aggregateEnd,
        payload: { subscription: 'profiles', sourceAggregateId: '' },
      }),
    ).toThrow();
    expect(() =>
      decodeService({
        ...aggregateEnd,
        aggregateId: 'consumer',
        payload: { subscription: 'profiles', sourceAggregateId: 'red' },
      }),
    ).toThrow();
  });

  it.effect(
    'rejects undeclared models, extra projected fields and mismatched model versions',
    () =>
      Effect.gen(function* () {
        const { readDb } = yield* openTestDb<IAnyModels>({
          ...exposedModels,
          note,
        });
        const contracts = makeServicePublisherSubscriptionContracts(
          'profiles',
          { service, version: 7, actor: servicePublisher },
        );
        for (const invalidRow of [
          memo,
          { ...gold, privateLabel: 'Hidden' },
          { ...gold, version: 2 },
        ]) {
          const invocation = yield* prepareAggregateInvocation({
            contract: contracts.startSubscription,
            command: decodeAggregate({
              ...serviceScope,
              commandName: 'startSubscription',
              sourceIndex: 4,
              payload: { subscription: 'profiles', rows: [alice, invalidRow] },
            }),
          });
          const exit = yield* evaluatePreparedContract(invocation, readDb).pipe(
            emptyContext,
            Effect.exit,
          );
          expect(Exit.findErrorOption(exit)).toMatchObject({
            value: {
              code: 'contract-program-failed',
            },
          });
          expect(yield* readDb.findMany(profile)).toEqual([]);
          expect(yield* readDb.findMany(badge)).toEqual([]);
          expect(yield* readDb.findMany(note)).toEqual([]);
        }
        const command = decodeAggregate({
          ...serviceScope,
          commandName: 'startSubscription',
          sourceIndex: 4,
          payload: { subscription: 'profiles', rows: [alice] },
        });
        if (command.commandName !== 'startSubscription') {
          throw new Error('Expected start command');
        }
        const prepared = yield* prepareAggregateInvocation({
          contract: contracts.startSubscription,
          command,
        });
        const duplicate = yield* evaluatePreparedContract(
          {
            ...prepared,
            command: {
              ...command,
              payload: {
                ...command.payload,
                rows: [...command.payload.rows, ...command.payload.rows],
              },
            },
          },
          readDb,
        ).pipe(emptyContext, Effect.exit);
        expect(Exit.findErrorOption(duplicate)).toMatchObject({
          value: { code: 'validate-command-payload-failed' },
        });
        expect(yield* readDb.findMany(profile)).toEqual([]);

        for (const wrongScope of [
          { ...command, publisherName: 'other' },
          { ...command, publisherVersion: 8 },
          {
            ...command,
            payload: { ...command.payload, subscription: 'notes' },
          },
          { ...command, payload: { ...command.payload, sourceIndex: 4 } },
        ]) {
          const exit = yield* prepareAggregateInvocation({
            contract: contracts.startSubscription,
            command: wrongScope,
          }).pipe(Effect.exit);
          expect(Exit.findErrorOption(exit)).toMatchObject({
            value: { code: 'validate-command-payload-failed' },
          });
        }
      }),
  );

  it.effect(
    'rolls back the first recorded operation when the second write fails',
    () =>
      Effect.gen(function* () {
        const { db, readDb } = yield* openTestDb<IAnyModels>(exposedModels);
        const contracts = makeServicePublisherSubscriptionContracts(
          'profiles',
          { service, version: 7, actor: servicePublisher },
        );
        db.run(sql`CREATE TRIGGER refuse_badge_after_profile BEFORE INSERT ON badge
      WHEN EXISTS (SELECT 1 FROM profile WHERE id = 'prf_alice')
      BEGIN SELECT RAISE(ABORT, 'UNIQUE constraint failed: badge.id'); END`);
        const invocation = yield* prepareAggregateInvocation({
          contract: contracts.applySubscriptionDelta,
          command: decodeAggregate({
            ...serviceScope,
            commandName: 'applySubscriptionDelta',
            sourceIndex: 4,
            payload: {
              subscription: 'profiles',
              previousSourceIndex: 0,
              upserted: [alice, gold],
              deleted: [],
            },
          }),
        });
        const output = yield* evaluatePreparedContract(invocation, readDb).pipe(
          emptyContext,
        );
        expect(output.operations).toMatchObject([
          { resourceId: alice.id },
          { resourceId: gold.id },
        ]);
        const exit = yield* apply(db, output.operations).pipe(Effect.exit);
        expect(Exit.findErrorOption(exit)).toMatchObject({
          value: { code: 'operation-unique-conflict' },
        });
        expect(yield* readDb.findMany(profile)).toEqual([]);
        expect(yield* readDb.findMany(badge)).toEqual([]);
      }),
  );
});
