import { describe, expect, it } from '@effect/vitest';
import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { makeAggregateContractExtension } from '@zerospin/core/contracts/makeAggregateContractExtension';
import { prepareAggregateInvocation } from '@zerospin/core/contracts/prepare/prepareAggregateInvocation';
import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import { primitives } from '@zerospin/shapes';
import { Effect, Schema } from 'effect';
import { assert, type Equals } from 'tsafe';

import { openTestDb } from '../../../tests/support/openTestDb.ts';

import { messageV1 } from './fixtures/messageV1.ts';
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
  const contract = makeContract({
    definition: defineAggregateContract('message'),
    version: 1,
    payload: { text: primitives.text() },
    result: Schema.String,
    operations: { create: messageV1.operations.create },
    guard: input =>
      Effect.sync(() => {
        expect(Object.keys(input).sort()).toEqual([
          'aggregateId',
          'db',
          'failures',
          'payload',
        ]);
        events.push(
          'guard',
          input.aggregateId,
          ...Object.keys(input.db.models),
        );
      }),
    program: input =>
      Effect.gen(function* () {
        expect(Object.keys(input).sort()).toEqual([
          'aggregateId',
          'db',
          'failures',
          'operations',
          'payload',
        ]);
        events.push('program', ...Object.keys(input.db.models));
        yield* input.operations.create({
          resourceId: 'msg_hello',
          attributes: { author: 'member', body: input.payload.text },
        });
        return input.payload.text;
      }),
  });
  return { contract, events };
}

describe('direct Aggregate evaluation', () => {
  const message = {
    ...submission,
    commandName: 'message',
    payload: { text: 'hello' },
  };
  it.effect(
    'passes only the extension address and declared business inputs',
    () =>
      Effect.gen(function* () {
        const { contract } = localMessage();
        const extension = makeAggregateContractExtension(contract, {
          models: {},
          operations: { create: messageV1.operations.create },
          program: input =>
            Effect.gen(function* () {
              expect(Object.keys(input).sort()).toEqual([
                'aggregateId',
                'commandId',
                'db',
                'failures',
                'operations',
                'payload',
              ]);
              expect(input.commandId).toBe('cmd_one');
              yield* input.operations.create({
                resourceId: 'msg_extension',
                attributes: { author: 'member', body: input.payload.text },
              });
            }),
        });
        const { readDb } = yield* openTestDb({ message: messageV1 });
        yield* extension.evaluate({
          ...message,
          commandId: 'cmd_one',
          db: readDb,
        });
      }),
  );
  it.effect(
    'gives a protected program the complete payload without authentication facts',
    () =>
      Effect.gen(function* () {
        const identity = makeIdentity({ account: primitives.text() });
        const contract = makeContract({
          definition: defineAggregateContract('post'),
          version: 2,
          payload: { sender: identity.account },
          result: Schema.String,
          operations: { create: messageV1.operations.create },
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
            return input.operations
              .create({
                resourceId: 'msg_post',
                attributes: { author: input.payload.sender, body: 'hello' },
              })
              .pipe(Effect.as(input.payload.sender));
          },
        });
        const { readDb: db } = yield* openTestDb({});
        const { result } = yield* contract.evaluate({
          db,
          command: {
            ...submission,
            commandName: 'post',
            contractVersion: 2,
            payload: { sender: 'alice' },
          },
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
        db,
      });
      expect(result).toMatchObject({
        operations: [{ operationName: 'create', resourceId: 'msg_hello' }],
        result: 'hello',
      });
      expect(events).toEqual(['guard', 'agg_team', 'program']);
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
  it.effect.each(refusals)(
    'refuses %j before either callback',
    ({ changed, code }) =>
      Effect.gen(function* () {
        const { contract, events } = localMessage();
        const { readDb: db } = yield* openTestDb({});
        const command = { ...message, ...changed };
        const input = { command, db };
        const error = yield* Effect.flip(contract.evaluate(input));
        expect(error).toMatchObject({ code });
        expect(events).toEqual([]);
      }),
  );

  it.effect.each(refusals)(
    'refuses Aggregate preparation with %j',
    ({ changed, code }) =>
      Effect.gen(function* () {
        const { contract } = localMessage();
        const command = { ...message, ...changed };
        const input = { command, contract };
        expect(
          yield* Effect.flip(prepareAggregateInvocation(input)),
        ).toMatchObject({ code });
      }),
  );

  it.effect('rejects a suspending program', () =>
    Effect.gen(function* () {
      const contract = makeContract({
        definition: defineAggregateContract('wait'),
        version: 1,
        payload: {},
        operations: { create: messageV1.operations.create },
        program: ({ operations }) =>
          Effect.gen(function* () {
            const body = yield* Effect.promise(() =>
              Promise.resolve('restored'),
            );
            yield* operations.create({
              resourceId: 'msg_restored',
              attributes: { author: 'member', body },
            });
          }),
      });
      const { readDb: db } = yield* openTestDb({});
      const command = { ...submission, commandName: 'wait', payload: {} };
      const input = { command, db };
      const error = yield* Effect.flip(contract.evaluate(input));
      expect(error).toMatchObject({ code: 'program-must-be-synchronous' });
    }),
  );
});
