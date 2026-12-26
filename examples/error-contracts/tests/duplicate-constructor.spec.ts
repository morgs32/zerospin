import { it } from '@effect/vitest';
import * as firstCopy from '@zerospin/error';
import * as Schema from 'effect/Schema';
import { expect, vi } from 'vitest';

// Keep the original imports while loading a second copy, as a bundler can.
vi.resetModules();
const secondCopy = await import('@zerospin/error');
const missing = { code: 'missing' } as const;

it('preserves a live error across copies without changing instanceof', () => {
  const error = secondCopy.ZerospinError.schema(missing).make({
    cause: 'private',
  });
  expect(error).not.toBeInstanceOf(firstCopy.ZerospinError);
  expect(firstCopy.isZerospinError(error)).toBe(true);
  expect(firstCopy.ensureZerospinError({ code: 'fallback', error })).toBe(
    error,
  );
  expect(Schema.is(firstCopy.ZerospinErrorSchema)(error)).toBe(true);
  expect(Schema.is(firstCopy.ZerospinError.schema(missing))(error)).toBe(true);
  expect(firstCopy.isZerospinError(error.toJson())).toBe(false);
  expect(firstCopy.isZerospinError({ ...error })).toBe(false);
});

it('keeps scoped errors distinct across copies of the same declaration', () => {
  const error = secondCopy.ContractError.schema(missing).make();
  expect(firstCopy.isZerospinError(error)).toBe(true);
  expect(Schema.is(firstCopy.ContractError.schema(missing))(error)).toBe(true);
  expect(Schema.is(firstCopy.ActorError.schema(missing))(error)).toBe(false);
  expect(Schema.is(firstCopy.ZerospinError.schema(missing))(error)).toBe(false);
});

it.each([
  { name: 'declared', extra: null, expected: 'matched' },
  { name: 'invalid extra', extra: { id: 1 }, expected: 'unknown' },
])('dispatches a failure decoded by another copy ($name)', props => {
  const { extra, expected } = props;
  const codec = secondCopy.ContractError.schema(missing);
  const wire = { ...codec.make().toJson(), extra };
  const failure = secondCopy.recognizeZerospinError(codec, wire);
  expect(
    firstCopy.matchZerospinErrorCode({
      failure,
      onMatch: { missing: () => 'matched' },
      onUnknown: () => 'unknown',
    }),
  ).toBe(expected);
  expect(failure.toJson()).toEqual(wire);
});
