import { describe, expect, it } from '@effect/vitest';
import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeServiceContractRelease } from '@zerospin/core/contracts/make/makeServiceContractRelease';
import { prepareServiceInvocation } from '@zerospin/core/contracts/prepare/prepareServiceInvocation';
import { resolveContractResult } from '@zerospin/core/contracts/resultCodec';
import { RowNotFound } from '@zerospin/core/contracts/RowNotFound';
import { sql } from 'drizzle-orm';
import { Effect, Exit, Schema } from 'effect';
import { vi } from 'vitest';

import { openTestDb } from '../../../tests/support/openTestDb.ts';

import { receiptV1 } from './fixtures/receipts/receiptV1.ts';

const submission = {
  kind: 'actor',
  serviceName: 'receipts',
  actorName: 'member',
  actorVersion: 1,
  claims: {},
  sessionName: 'chat',
  contractVersion: 1,
  payload: {},
} as const;

describe('Service contract outputs', () => {
  it.effect('validates the complete operation batch', () =>
    Effect.gen(function* () {
      const { readDb: db } = yield* openTestDb({});
      const contract = makeServiceContractRelease(
        defineServiceContract('invalidBatch'),
        {
          version: 1,
          payload: {},
          program: () => Effect.void,
        },
      );
      Object.defineProperty(contract, 'operationsSchema', {
        value: Schema.Tuple([Schema.Never]),
      });
      const command = { ...submission, commandName: 'invalidBatch' };
      const input = { command, claims: null, db };
      const error = yield* Effect.flip(contract.evaluate(input));
      expect(error).toMatchObject({
        code: 'contract-program-operation-invalid',
        message: expect.stringContaining(
          'Invalid complete contract operation batch',
        ),
      });
    }),
  );

  const invalid = { value: 'ok', unexpected: true };
  function readContract() {
    const program = vi.fn(() => Effect.succeed(invalid));
    const contract = makeServiceContractRelease(defineServiceContract('read'), {
      version: 1,
      payload: {},
      result: Schema.Struct({ value: Schema.String }),
      program,
    });
    return { contract, program };
  }
  const scope = { aggregateId: 'box' };
  const forbidden = 'contract-service-aggregate-id-forbidden';
  it.effect.each([
    {
      field: 'excess result',
      changed: {},
      calls: 1,
      code: 'contract-program-result-invalid',
    },
    { field: 'Aggregate scope', changed: scope, calls: 0, code: forbidden },
  ])('refuses $field', ({ changed, calls, code }) =>
    Effect.gen(function* () {
      const { readDb: db } = yield* openTestDb({});
      const { contract, program } = readContract();
      const command = { ...submission, commandName: 'read', ...changed };
      const input = { command, claims: null, db };
      expect(yield* Effect.flip(contract.evaluate(input))).toMatchObject({
        code,
      });
      expect(program).toHaveBeenCalledTimes(calls);
    }),
  );

  it.effect.each([
    { changed: scope, code: forbidden },
    {
      changed: { commandName: 'other' },
      code: 'contract-command-name-mismatch',
    },
    {
      changed: { contractVersion: 2 },
      code: 'contract-payload-version-unsupported',
    },
  ])('refuses Service preparation with $changed', ({ changed, code }) =>
    Effect.gen(function* () {
      const { contract } = readContract();
      const command = { ...submission, commandName: 'read', ...changed };
      const input = { command, contract, claims: null };
      expect(yield* Effect.flip(prepareServiceInvocation(input))).toMatchObject(
        { code },
      );
    }),
  );

  const mismatch = 'contract-result-identity-mismatch';
  const saved = {
    commandName: 'read',
    contractVersion: 1,
    result: { value: 'ok' },
  };
  it.effect.each([
    { changed: { commandName: 'other' }, code: mismatch },
    { changed: { contractVersion: 2 }, code: mismatch },
    {
      changed: { result: invalid },
      code: 'contract-result-decode-failed',
    },
  ])('refuses retained result with %j', ({ changed, code }) =>
    Effect.gen(function* () {
      const { contract } = readContract();
      const result = resolveContractResult(contract, { ...saved, ...changed });
      expect((yield* Effect.flip(result)).code).toBe(code);
    }),
  );

  it.effect('distinguishes a missing row from a SQLite failure', () =>
    Effect.gen(function* () {
      const { db, readDb, config } = yield* openTestDb({
        receipt: receiptV1,
      });
      const requireReceipt = makeServiceContractRelease(
        defineServiceContract('requireReceipt'),
        {
          version: 1,
          payload: {},
          models: { receipt: { model: receiptV1, fields: [] } },
          failures: { rowNotFound: RowNotFound },
          program: ({ db }) =>
            db.findFirstOrThrow(receiptV1).pipe(Effect.asVoid),
        },
      );
      const command = { ...submission, commandName: 'requireReceipt' };
      const input = { command, claims: null, db: readDb };
      expect(yield* Effect.flip(requireReceipt.evaluate(input))).toMatchObject({
        scope: 'contract',
        code: 'row-not-found',
      });

      db.run(
        sql`DROP TABLE ${sql.identifier(config.definition.tables.receipt!.physicalName)}`,
      );
      const exit = yield* Effect.exit(requireReceipt.evaluate(input));
      expect(Exit.findDefect(exit)).toMatchObject({
        success: { cause: { message: 'no such table: receipt' } },
      });
    }),
  );
});
