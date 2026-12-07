import { expect, it } from '@effect/vitest';
import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeServiceContractRelease } from '@zerospin/core/contracts/make/makeServiceContractRelease';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { openTestDb } from '../../../tests/support/openTestDb.ts';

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
