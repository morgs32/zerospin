import { it } from '@effect/vitest';
import { defineAggregate } from '@zerospin/core/aggregate/defineAggregate';
import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';
import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { sha256 } from '@zerospin/core/utils/sha256';
import { ContractError } from '@zerospin/error';
import { defineModel, makeModel } from '@zerospin/sdk';
import { makeSystem } from '@zerospin/sdk/server';
import { primitives } from '@zerospin/shapes';
import { sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { expect, onTestFinished, vi } from 'vitest';

import { createNativeSystem } from '../src/createNativeSystem.ts';
import { makeNativeNodeDb } from '../src/makeNativeNodeDb.ts';
import * as native from '../src/openNativeSqlite.ts';

import { nativeSqliteFile } from './nativeSqliteFile.ts';

const observedNumber = makeModel({
  definition: defineModel({ name: 'observedNumber', abbreviation: 'obs' }),
  version: 1,
  attributes: { value: primitives.integer() },
  indexes: [],
});

const evaluateNumber = makeContract({
  definition: defineAggregateContract('evaluateNumber'),
  version: 1,
  payload: { number: primitives.integer() },
  result: Schema.NullOr(Schema.Number),
  operations: { record: observedNumber.operations.create },
  failures: {
    negative: ContractError.schema({ code: 'negative-number' }),
  },
  program: Effect.fn(function* ({ payload, failures, operations }) {
    if (payload.number < 0) {
      return yield* failures.negative.make({
        message: 'Expected a nonnegative number',
      });
    }
    yield* operations.record({
      resourceId: `obs_${payload.number}`,
      attributes: { value: payload.number },
    });
    return payload.number === 0 ? null : payload.number;
  }),
});

const system = makeSystem({
  name: 'numbers',
  aggregates: {
    number: {
      releases: {
        1: makeAggregate({
          definition: defineAggregate({ name: 'number' }),
          version: 1,
          actors: {},
          models: { observedNumber },
          contracts: { evaluateNumber },
        }),
      },
    },
  },
});

const systemId = 'sys_numbers';
const aggregateId = 'num_main';

async function nativeSystemFiles() {
  const key = sha256(aggregateId);
  const catalog = await nativeSqliteFile();
  const chain = await nativeSqliteFile();
  const repo = await nativeSqliteFile();
  const archive = await nativeSqliteFile();
  const files = new Map([
    ['native_system', catalog],
    [`chain_${key}`, chain],
    [`resource_${key}`, repo],
    [`history_${key}`, archive],
  ]);
  const existing = new Set<string>();
  vi.spyOn(native, 'nativeSqliteExists').mockImplementation(name =>
    existing.has(name),
  );
  const opened = vi
    .spyOn(native, 'openNativeSqlite')
    .mockImplementation((name, props) => {
      const file = files.get(name);
      if (!file) throw new Error(`Unexpected Native System file ${name}`);
      if (!props?.readOnly) existing.add(name);
      return file;
    });
  onTestFinished(() => {
    vi.restoreAllMocks();
  });

  return { files, chain, repo, archive, opened };
}

it('restores the original Native System outcome after interrupted publication', async () => {
  const { chain, repo, archive } = await nativeSystemFiles();
  const first = createNativeSystem(system);
  onTestFinished(first.dispose);
  first.initialize({ systemId, requireExistingStorage: false });
  expect(first.snapshot({ aggregateId })).toEqual({
    resources: { observedNumber: [] },
    recoveryFailure: null,
  });

  repo.sqlite3.exec(
    repo.db,
    "CREATE TEMP TRIGGER interrupt_execution BEFORE INSERT ON aggregateVersionChainOutbox BEGIN SELECT RAISE(ABORT, 'execution interrupted'); END",
  );
  expect(() =>
    first.execute({
      aggregateId,
      commandName: 'evaluateNumber',
      payload: { number: 42 },
    }),
  ).toThrow(
    expect.objectContaining({
      name: 'DrizzleQueryError',
      cause: expect.objectContaining({
        message: 'execution interrupted',
        code: 19,
      }),
    }),
  );
  const columns = sql`SELECT id, aggregateIndex, disposition, result, finalizedAt FROM commands`;
  const chainDb = makeNativeNodeDb(chain);
  const [pending] = await chainDb.all<{ id: string }>(columns);
  expect(pending).toEqual({
    id: expect.stringMatching(/^cmd_/),
    aggregateIndex: 1,
    disposition: null,
    result: null,
    finalizedAt: null,
  });
  repo.sqlite3.exec(repo.db, 'DROP TRIGGER interrupt_execution');
  archive.sqlite3.exec(
    archive.db,
    "CREATE TEMP TRIGGER interrupt_publication BEFORE INSERT ON commands BEGIN SELECT RAISE(ABORT, 'publication interrupted'); END",
  );
  expect(() => first.snapshot({ aggregateId })).toThrow(
    expect.objectContaining({
      name: 'DrizzleQueryError',
      cause: expect.objectContaining({
        message: 'publication interrupted',
        code: 19,
      }),
    }),
  );
  const retained = await makeNativeNodeDb(repo).all(sql`
    SELECT id, aggregateIndex, dispositionChainHash, disposition, result, finalizedAt
    FROM aggregateVersionChainOutbox
  `);
  expect(retained).toEqual([
    {
      id: pending?.id,
      aggregateIndex: 1,
      dispositionChainHash: expect.stringMatching(/^[a-f0-9]{64}$/),
      disposition: 'Success',
      result: '42',
      finalizedAt: expect.any(Number),
    },
  ]);
  archive.sqlite3.exec(archive.db, 'DROP TRIGGER interrupt_publication');
  first.dispose();

  const reopened = createNativeSystem(system);
  onTestFinished(reopened.dispose);
  expect(
    reopened.initialize({ systemId, requireExistingStorage: true })
      .recoveryFailures,
  ).toEqual([]);
  const archiveDb = makeNativeNodeDb(archive);
  expect(
    await archiveDb.all(sql`
    SELECT id, aggregateIndex, dispositionChainHash, disposition, result, finalizedAt
    FROM commands
  `),
  ).toEqual(retained);
  expect(await chainDb.all(columns)).toEqual([]);
  expect(reopened.snapshot({ aggregateId }).resources).toMatchObject({
    observedNumber: [{ id: 'obs_42', value: 42 }],
  });
});

it('retains an authored refusal and a successful JSON null result', async () => {
  const { archive } = await nativeSystemFiles();
  const first = createNativeSystem(system);
  onTestFinished(first.dispose);
  first.initialize({ systemId, requireExistingStorage: false });
  expect(
    first.execute({
      aggregateId,
      commandName: 'evaluateNumber',
      payload: { number: -1 },
    }),
  ).toMatchObject({
    admittedCommand: { aggregateIndex: 1 },
    outcome: {
      _tag: 'Failure',
      failure: { code: 'negative-number' },
      finalizedAt: expect.any(Date),
    },
  });
  expect(
    first.execute({
      aggregateId,
      commandName: 'evaluateNumber',
      payload: { number: 0 },
    }),
  ).toMatchObject({
    admittedCommand: { aggregateIndex: 2 },
    outcome: { _tag: 'Success', success: null, finalizedAt: expect.any(Date) },
  });
  expect(
    await makeNativeNodeDb(archive).all(
      sql`SELECT result FROM commands WHERE aggregateIndex = 2`,
    ),
  ).toEqual([{ result: 'null' }]);
});

it('rejects an incompatible registered Archive before opening any writable file', async () => {
  const { files, archive, opened } = await nativeSystemFiles();
  const first = createNativeSystem(system);
  onTestFinished(first.dispose);
  first.initialize({ systemId, requireExistingStorage: false });
  first.snapshot({ aggregateId });
  first.dispose();

  // The catalog marker is current but the Archive's physical layout differs.
  archive.sqlite3.exec(archive.db, 'ALTER TABLE commands DROP COLUMN result');
  const backup = () =>
    [...files.values()].map(file => file.sqlite3.serialize(file.db, 'main'));
  const before = backup();
  opened.mockClear();
  const incompatible = createNativeSystem(system);
  onTestFinished(incompatible.dispose);
  expect(() =>
    incompatible.initialize({ systemId, requireExistingStorage: true }),
  ).toThrow(
    'Database table "commands" differs from its declaration: column count differs',
  );
  expect(opened.mock.calls.every(([, options]) => options?.readOnly)).toBe(
    true,
  );
  expect(backup()).toEqual(before);
});
