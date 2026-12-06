import { expect, it } from '@effect/vitest';
import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeAggregateContractRelease } from '@zerospin/core/contracts/make/makeAggregateContractRelease';
import { makeServiceContractRelease } from '@zerospin/core/contracts/make/makeServiceContractRelease';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { openTestDb } from '../../../tests/support/openTestDb.ts';

import { receiptV1 } from './fixtures/receipts/receiptV1.ts';

it.effect(
  'evaluates an ID-free Aggregate session input with scoped reads and guard-first order',
  () =>
    Effect.gen(function* () {
      const events: string[] = [];
      let scopedModels: string[] = [];
      const contract = makeAggregateContractRelease(
        defineAggregateContract('localMessage'),
        {
          version: 1,
          payload: { text: primitives.text() },
          result: Schema.Struct({ text: Schema.String }),
          guard: input =>
            Effect.sync(() => {
              events.push(`guard:${input.kind}:${input.aggregateId}`);
              scopedModels = Object.keys(input.db.models);
            }),
          program: input =>
            Effect.sync(() => {
              events.push('program');
              return { text: input.payload.text };
            }),
        },
      );
      const { readDb } = yield* openTestDb({ receipt: receiptV1 });
      const evaluated = yield* contract.evaluate({
        command: {
          commandName: contract.commandName,
          contractVersion: contract.version,
          payload: { text: 'hello' },
          aggregateId: 'agg_team',
          aggregateName: 'team',
          aggregateVersion: 1,
          kind: 'actor',
          actorName: 'member',
          actorVersion: 1,
          claims: { userId: 'usr_member' },
          sessionName: 'chat',
          sessionId: 'sesn_test',
        },
        claims: null,
        db: readDb,
      });

      expect(evaluated).toEqual({
        operations: [],
        result: { text: 'hello' },
      });
      expect(events).toEqual(['guard:actor:agg_team', 'program']);
      expect(scopedModels).toEqual([]);
    }),
);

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
