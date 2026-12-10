import { expect, it } from '@effect/vitest';
import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeServiceContractRelease } from '@zerospin/core/contracts/make/makeServiceContractRelease';
import { RowNotFound } from '@zerospin/core/contracts/RowNotFound';
import { sql } from 'drizzle-orm';
import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Schema from 'effect/Schema';

import { openTestDb } from '../../../tests/support/openTestDb.ts';

import { receiptV1 } from './fixtures/receipts/receiptV1.ts';

it.effect('validates the complete operation batch and result', () =>
  Effect.gen(function* () {
    const { readDb } = yield* openTestDb({});
    const batchContract = makeServiceContractRelease(
      defineServiceContract('invalidBatch'),
      {
        version: 1,
        payload: {},
        program: () => Effect.void,
      },
    );
    Object.defineProperty(batchContract, 'operationsSchema', {
      value: Schema.Tuple([Schema.Never]),
    });
    const invalidBatch = yield* Effect.flip(
      batchContract.evaluate({
        command: {
          commandName: batchContract.commandName,
          contractVersion: batchContract.version,
          payload: {},
          serviceName: 'receipts',
          kind: 'actor',
          actorName: 'member',
          actorVersion: 1,
          claims: {},
          sessionName: 'chat',
        },
        claims: null,
        db: readDb,
      }),
    );
    expect(invalidBatch).toMatchObject({
      code: 'contract-program-operation-invalid',
    });

    const invalidResultContract = makeServiceContractRelease(
      defineServiceContract('invalidResult'),
      {
        version: 1,
        payload: {},
        result: Schema.Struct({ value: Schema.String }),
        program: () => Effect.succeed({ value: 'ok', unexpected: true }),
      },
    );
    const invalidResult = yield* Effect.flip(
      invalidResultContract.evaluate({
        command: {
          commandName: invalidResultContract.commandName,
          contractVersion: invalidResultContract.version,
          payload: {},
          serviceName: 'receipts',
          kind: 'actor',
          actorName: 'member',
          actorVersion: 1,
          claims: {},
          sessionName: 'chat',
        },
        claims: null,
        db: readDb,
      }),
    );
    expect(invalidResult).toMatchObject({
      code: 'contract-program-result-invalid',
    });
  }),
);

it.effect(
  'keeps a missing required row distinct from a failed SQLite read',
  () =>
    Effect.gen(function* () {
      const { db, readDb, config } = yield* openTestDb({ receipt: receiptV1 });
      const contract = makeServiceContractRelease(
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
      const input = {
        command: {
          commandName: contract.commandName,
          contractVersion: contract.version,
          payload: {},
          kind: 'actor' as const,
          serviceName: 'receipts',
          actorName: 'member',
          actorVersion: 1,
          claims: {},
          sessionName: 'chat',
        },
        claims: null,
        db: readDb,
      };
      expect(yield* Effect.flip(contract.evaluate(input))).toMatchObject({
        scope: 'contract',
        code: 'row-not-found',
      });

      db.run(
        sql`DROP TABLE ${sql.identifier(config.definition.tables.receipt!.physicalName)}`,
      );
      const exit = yield* Effect.exit(contract.evaluate(input));
      if (Exit.isSuccess(exit)) {
        throw new Error('Expected a SQLite execution failure');
      }
      expect(exit.cause.reasons.some(Cause.isDieReason)).toBe(true);
    }),
);
