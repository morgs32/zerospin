import { describe, expect, it } from '@effect/vitest';
import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeAggregateContractRelease } from '@zerospin/core/contracts/make/makeAggregateContractRelease';
import { prepareAggregateInvocation } from '@zerospin/core/contracts/prepare/prepareAggregateInvocation';
import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import { primitives } from '@zerospin/shapes';
import { Effect, Schema } from 'effect';
import { assert, type Equals } from 'tsafe';

import { openTestDb } from '../../../tests/support/openTestDb.ts';

import { receiptV1 } from './fixtures/receipts/receiptV1.ts';

const submission = {
  contractVersion: 1,
  aggregateName: 'team',
  aggregateVersion: 1,
  aggregateId: 'agg_team',
  kind: 'actor',
  actorName: 'member',
  actorVersion: 1,
  claims: { userId: 'member' },
  sessionName: 'chat',
  sessionId: 'sesn_test',
} as const;

function localMessage() {
  const events: string[] = [];
  const contract = makeAggregateContractRelease(
    defineAggregateContract('message'),
    {
      version: 1,
      payload: { text: primitives.text() },
      claims: Schema.Struct({ userId: Schema.String }),
      result: Schema.String,
      guard: ({ kind, aggregateId, db }) =>
        Effect.sync(() => {
          events.push('guard', kind, aggregateId, ...Object.keys(db.models));
        }),
      program: ({ payload, db }) =>
        Effect.sync(() => {
          events.push('program', ...Object.keys(db.models));
          return payload.text;
        }),
    },
  );
  return { contract, events };
}

describe('direct Aggregate evaluation', () => {
  const message = {
    ...submission,
    commandName: 'message',
    payload: { text: 'hello' },
  };
  it.effect(
    'gives a protected program the complete payload without authentication facts',
    () =>
      Effect.gen(function* () {
        const identity = makeIdentity({ account: primitives.text() });
        const contract = makeAggregateContractRelease(
          defineAggregateContract('post'),
          {
            version: 2,
            payload: { sender: identity.account },
            result: Schema.String,
            program: input => {
              assert<
                Equals<
                  Extract<
                    keyof typeof input,
                    'claims' | 'identity' | 'command' | 'kind'
                  >,
                  never
                >
              >();
              expect(Object.keys(input).sort()).toEqual([
                'aggregateId',
                'db',
                'failures',
                'operations',
                'payload',
              ]);
              return Effect.succeed(input.payload.sender);
            },
          },
        );
        const { readDb: db } = yield* openTestDb({});
        const { result } = yield* contract.evaluate({
          db,
          command: {
            ...submission,
            commandName: 'post',
            contractVersion: 2,
            payload: { sender: 'alice' },
          },
          claims: { role: 'moderator' },
        });
        expect(result).toBe('alice');
      }),
  );

  it.effect('scopes both callbacks on an ID-free submission', () =>
    Effect.gen(function* () {
      const { contract, events } = localMessage();
      const { readDb: db } = yield* openTestDb({ receipt: receiptV1 });
      const result = yield* contract.evaluate({
        command: message,
        claims: message.claims,
        db,
      });
      expect(result).toEqual({ operations: [], result: 'hello' });
      expect(events).toEqual(['guard', 'actor', 'agg_team', 'program']);
    }),
  );

  const refusals = [
    { changed: { aggregateId: '' }, code: 'contract-aggregate-id-required' },
    {
      changed: { commandName: 'other' },
      code: 'contract-command-name-mismatch',
    },
    {
      changed: { contractVersion: 2 },
      code: 'contract-payload-version-unsupported',
    },
  ];
  it.effect.each([
    ...refusals,
    {
      changed: { claims: { userId: 'member', admin: true } },
      code: 'contract-claims-invalid',
    },
  ])('refuses %j before either callback', ({ changed, code }) =>
    Effect.gen(function* () {
      const { contract, events } = localMessage();
      const { readDb: db } = yield* openTestDb({});
      const command = { ...message, ...changed };
      const input = { command, claims: command.claims, db };
      const error = yield* Effect.flip(contract.evaluate(input));
      expect(error).toMatchObject({ code });
      expect(events).toEqual([]);
    }),
  );

  it.effect.each([
    ...refusals,
    {
      changed: { claims: { userId: 123 } },
      code: 'contract-claims-invalid',
    },
  ])('refuses Aggregate preparation with %j', ({ changed, code }) =>
    Effect.gen(function* () {
      const { contract } = localMessage();
      const command = { ...message, ...changed };
      const input = { command, contract, claims: command.claims };
      expect(
        yield* Effect.flip(prepareAggregateInvocation(input)),
      ).toMatchObject({ code });
    }),
  );

  it.effect('rejects a suspending program', () =>
    Effect.gen(function* () {
      const contract = makeAggregateContractRelease(
        defineAggregateContract('wait'),
        {
          version: 1,
          payload: {},
          program: () => Effect.promise(() => Promise.resolve()),
        },
      );
      const { readDb: db } = yield* openTestDb({});
      const command = { ...submission, commandName: 'wait', payload: {} };
      const input = { command, claims: null, db };
      const error = yield* Effect.flip(contract.evaluate(input));
      expect(error).toMatchObject({ code: 'program-must-be-synchronous' });
    }),
  );
});
