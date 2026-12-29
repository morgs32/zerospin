import { expect, it } from '@effect/vitest';
import { CommandOutcomeSchema } from '@zerospin/core/contracts/CommandOutcomeSchema';
import { encodeDispositionTuple } from '@zerospin/core/contracts/dispositionChainHash';
import * as Schema from 'effect/Schema';

const finalizedAt = '2026-10-27T00:00:00.000Z';
const isDecodedOutcome = Schema.is(Schema.toType(CommandOutcomeSchema));

it.each([
  {
    wire: { _tag: 'Success', success: null, finalizedAt },
    tuple: '["previous",7,"cmd_one","Success"]',
  },
  {
    wire: {
      _tag: 'Failure',
      failure: {
        _tag: 'ZerospinError',
        code: 'invalid-move',
        scope: 'contract',
        message: 'Invalid move',
        status: null,
        extra: { turn: 3 },
      },
      finalizedAt,
    },
    tuple: '["previous",7,"cmd_one","Failure"]',
  },
])(
  'round-trips a flat $wire._tag and hashes only its disposition',
  ({ wire, tuple }) => {
    const outcome = Schema.decodeUnknownSync(CommandOutcomeSchema)(wire);
    expect(outcome).toEqual({ ...wire, finalizedAt: new Date(finalizedAt) });
    expect(isDecodedOutcome(outcome)).toBe(true);
    expect(isDecodedOutcome(wire)).toBe(false);
    expect(Schema.encodeSync(CommandOutcomeSchema)(outcome)).toEqual(wire);
    expect(
      encodeDispositionTuple({
        previousHash: 'previous',
        index: 7,
        commandId: 'cmd_one',
        outcome,
      }),
    ).toBe(tuple);
  },
);

it.each([
  { problem: 'missing success', wire: { _tag: 'Success', finalizedAt } },
  {
    problem: 'invalid failure',
    wire: { _tag: 'Failure', failure: null, finalizedAt },
  },
  {
    problem: 'missing finalization time',
    wire: { _tag: 'Success', success: null },
  },
])('rejects a finalized outcome with $problem', ({ wire }) => {
  expect(() => Schema.decodeUnknownSync(CommandOutcomeSchema)(wire)).toThrow();
});
