import { describe, expect, it } from '@effect/vitest';
import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { upgradeContract } from '@zerospin/core/contracts/make/upgradeContract';
import { prepareServiceInvocation } from '@zerospin/core/contracts/prepare/prepareServiceInvocation';
import { resolveContractResult } from '@zerospin/core/contracts/resultCodec';
import { RowNotFound } from '@zerospin/core/contracts/RowNotFound';
import { primitives } from '@zerospin/shapes';
import { sql } from 'drizzle-orm';
import { Effect, Exit, Schema } from 'effect';
import { vi } from 'vitest';

import { openTestDb } from '../../../tests/support/openTestDb.ts';

import { receiptV1 } from './fixtures/receipts/receiptV1.ts';

const submission = {
  serviceName: 'receipts',
  actorName: 'member',
  actorVersion: 1,
  claims: { identity: { userId: 'member' } },
  sessionName: 'chat',
  contractVersion: 1,
  payload: {},
} as const;

const request = {
  resourceId: 'rcp_one',
  attributes: {
    recipient: 'alice',
    deliveryState: 'pending',
    providerReference: null,
    failureMessage: null,
    continuationCommandId: null,
  },
} as const;

describe('Service contract outputs', () => {
  it.effect('validates the complete operation batch', () =>
    Effect.gen(function* () {
      const { readDb: db } = yield* openTestDb({ receipt: receiptV1 });
      const contract = makeContract({
        definition: defineServiceContract('invalidBatch'),
        version: 1,
        payload: {},
        operations: { create: receiptV1.operations.create },
        program: ({ operations }) => operations.create(request),
      });
      Object.defineProperty(contract, 'operationsSchema', {
        value: Schema.Tuple([Schema.Never]),
      });
      const command = { ...submission, commandName: 'invalidBatch' };
      const input = { command, db };
      const error = yield* Effect.flip(contract.evaluate(input));
      expect(error).toMatchObject({
        code: 'contract-program-operation-invalid',
        message: expect.stringContaining(
          'Invalid complete contract operation batch',
        ),
      });
    }),
  );

  it.effect(
    'validates an inherited program result with the upgraded codec',
    () =>
      Effect.gen(function* () {
        const { readDb: db } = yield* openTestDb({ receipt: receiptV1 });
        const original = makeContract({
          definition: defineServiceContract('requestReceipt'),
          version: 1,
          payload: { skip: primitives.boolean(), reference: primitives.text() },
          result: Schema.String,
          operations: { create: receiptV1.operations.create },
          program: ({ operations, payload }) =>
            Effect.gen(function* () {
              if (!payload.skip) yield* operations.create(request);
              return payload.reference;
            }),
        });
        const upgraded = upgradeContract({
          from: original,
          version: 2,
          result: Schema.NonEmptyString,
        });
        const command = {
          ...submission,
          commandName: 'requestReceipt',
          payload: { skip: false, reference: '' },
        };
        expect(
          yield* upgraded.evaluate({
            command: {
              ...command,
              contractVersion: 2,
              payload: { skip: true, reference: 'skipped' },
            },
            db,
          }),
        ).toEqual({ operations: [], result: 'skipped' });
        expect(yield* original.evaluate({ command, db })).toMatchObject({
          result: '',
        });
        expect(
          yield* Effect.flip(
            upgraded.evaluate({
              command: { ...command, contractVersion: 2 },
              db,
            }),
          ),
        ).toMatchObject({ code: 'contract-program-result-invalid' });
      }),
  );

  const invalid = { value: 'ok', unexpected: true };
  function requestContract() {
    const onExecute = vi.fn();
    const contract = makeContract({
      definition: defineServiceContract('requestReceipt'),
      version: 1,
      payload: {},
      result: Schema.Struct({ value: Schema.String }),
      operations: { create: receiptV1.operations.create },
      program: ({ operations }) => {
        onExecute();
        return operations.create(request).pipe(Effect.as(invalid));
      },
    });
    return { contract, onExecute };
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
      const { readDb: db } = yield* openTestDb({ receipt: receiptV1 });
      const { contract, onExecute } = requestContract();
      const command = {
        ...submission,
        commandName: 'requestReceipt',
        ...changed,
      };
      const input = { command, db };
      expect(yield* Effect.flip(contract.evaluate(input))).toMatchObject({
        code,
      });
      expect(onExecute).toHaveBeenCalledTimes(calls);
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
      const { contract } = requestContract();
      const command = {
        ...submission,
        commandName: 'requestReceipt',
        ...changed,
      };
      const input = { command, contract };
      expect(yield* Effect.flip(prepareServiceInvocation(input))).toMatchObject(
        { code },
      );
    }),
  );

  const mismatch = 'contract-result-identity-mismatch';
  const saved = {
    commandName: 'requestReceipt',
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
      const { contract } = requestContract();
      const result = resolveContractResult(contract, { ...saved, ...changed });
      expect((yield* Effect.flip(result)).code).toBe(code);
    }),
  );

  it.effect('distinguishes a missing row from a SQLite failure', () =>
    Effect.gen(function* () {
      const { db, readDb, config } = yield* openTestDb({
        receipt: receiptV1,
      });
      const retryReceipt = makeContract({
        definition: defineServiceContract('retryReceipt'),
        version: 1,
        payload: {},
        models: { receipt: { model: receiptV1, fields: [] } },
        failures: { rowNotFound: RowNotFound },
        operations: { update: receiptV1.operations.update },
        program: ({ db, operations }) =>
          Effect.gen(function* () {
            const receipt = yield* db.findFirstOrThrow(receiptV1);
            yield* operations.update({
              resourceId: receipt.id,
              attributes: { deliveryState: 'pending' },
            });
          }),
      });
      const command = { ...submission, commandName: 'retryReceipt' };
      const input = { command, db: readDb };
      expect(yield* Effect.flip(retryReceipt.evaluate(input))).toMatchObject({
        scope: 'contract',
        code: 'row-not-found',
      });

      db.run(
        sql`DROP TABLE ${sql.identifier(config.definition.tables.receipt!.physicalName)}`,
      );
      const exit = yield* Effect.exit(retryReceipt.evaluate(input));
      expect(Exit.findDefect(exit)).toMatchObject({
        success: { cause: { message: 'no such table: receipt' } },
      });
    }),
  );
});
