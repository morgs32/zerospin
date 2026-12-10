import { expect, it } from '@effect/vitest';
import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeAggregateContractRelease } from '@zerospin/core/contracts/make/makeAggregateContractRelease';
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

it.effect(
  'rejects an ordinary program that suspends during direct evaluation',
  () =>
    Effect.gen(function* () {
      const contract = makeAggregateContractRelease(
        defineAggregateContract('suspendedRead'),
        {
          version: 1,
          payload: {},
          program: () => Effect.promise(() => Promise.resolve()),
        },
      );
      const { readDb } = yield* openTestDb({ receipt: receiptV1 });
      const failure = yield* Effect.flip(
        contract.evaluate({
          command: {
            kind: 'system',
            id: 'cmd_suspending',
            aggregateId: 'agg_team',
            aggregateName: 'team',
            aggregateVersion: 1,
            commandName: contract.commandName,
            contractVersion: contract.version,
            payload: {},
          },
          db: readDb,
          claims: null,
        }),
      );
      expect(failure).toMatchObject({ code: 'program-must-be-synchronous' });
    }),
);
