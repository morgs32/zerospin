import { describe, expect, expectTypeOf, it } from '@effect/vitest';
import {
  ActorError,
  AggregateError,
  ContractError,
  encodeError,
  matchZerospinErrorCode,
  recognizeZerospinError,
  ZerospinError,
} from '@zerospin/error';
import { Effect, Schema } from 'effect';

const TimeoutError = ZerospinError.schema({
  code: 'test-backend-timeout',
  message: 'Backend is not responding.',
  extra: Schema.Struct({
    timeoutMs: Schema.Int.check(Schema.isGreaterThan(0)),
  }),
});
const UnavailableError = ZerospinError.schema({
  code: 'test-unavailable',
  message: 'No session is available.',
});
const FailureSchema = Schema.Union([TimeoutError, UnavailableError]);
const wire = {
  _tag: 'ZerospinError',
  code: 'test-backend-timeout',
  message: 'Backend is not responding.',
  status: null,
  extra: { timeoutMs: 10_000 },
};

describe('framework diagnostics', () => {
  it.effect(
    'round trips typed diagnostics without leaking a private cause',
    () =>
      Effect.gen(function* () {
        const failure = TimeoutError.make({
          cause: 'private',
          extra: { timeoutMs: 10_000 },
        });
        expect(failure.toJson()).toEqual(wire);
        expect(Schema.encodeSync(TimeoutError)(failure)).toEqual(wire);
        expect(Schema.decodeUnknownSync(TimeoutError)(wire).toJson()).toEqual(
          wire,
        );
        const encoded = yield* encodeError(failure);
        expect(encoded).toEqual(wire);
        if (encoded.code !== 'error-serialization-failed') {
          expectTypeOf(encoded.extra.timeoutMs).toEqualTypeOf<number>();
        }
        const matched = matchZerospinErrorCode({
          failure: recognizeZerospinError(FailureSchema, encoded),
          onMatch: {
            'test-backend-timeout': error => {
              expectTypeOf(error.extra.timeoutMs).toEqualTypeOf<number>();
              return error.extra.timeoutMs;
            },
          },
          onUnknown: () => -1,
        });
        expect(matched).toBe(10_000);
      }),
  );

  it('defaults missing diagnostics to null and permits a message override', () => {
    expect(UnavailableError.make().extra).toBeNull();
    expect(UnavailableError.make({ message: 'Detached' }).message).toBe(
      'Detached',
    );
  });

  it.each([
    { args: [], issue: 'Expected object' },
    { args: [{ extra: { timeoutMs: 'slow' } }], issue: 'timeoutMs' },
  ])('rejects invalid diagnostic arguments $args', ({ args, issue }) => {
    expect(() => Reflect.apply(TimeoutError.make, undefined, args)).toThrow(
      issue,
    );
  });

  it.each([
    { changed: { extra: { timeoutMs: -1 } }, issue: 'timeoutMs' },
    { changed: { scope: 'contract' }, issue: 'scope' },
    { changed: { extra: { ...wire.extra, admin: true } }, issue: 'admin' },
  ])('refuses malformed $issue for a known code', ({ changed, issue }) => {
    const malformed = { ...wire, ...changed };
    expect(() =>
      Schema.decodeUnknownSync(TimeoutError, { onExcessProperty: 'error' })(
        malformed,
      ),
    ).toThrow(issue);
    const failure = recognizeZerospinError(FailureSchema, malformed);
    expect(
      matchZerospinErrorCode({
        failure,
        onMatch: { 'test-backend-timeout': () => true },
        onUnknown: () => false,
      }),
    ).toBe(false);
  });

  it.effect('strips nested private details from objects and arrays', () =>
    Effect.gen(function* () {
      const ContextError = ZerospinError.schema({
        code: 'context',
        extra: Schema.Struct({ context: Schema.Json }),
      });
      const nested = { cause: 'secret', stack: 'secret', detail: 'safe' };
      const failure = ContextError.make({
        cause: 'secret',
        extra: { context: [nested, nested] },
      });
      const encoded = yield* encodeError(failure);
      expect(encoded).toEqual({
        _tag: 'ZerospinError',
        code: 'context',
        message: 'context',
        status: null,
        extra: { context: [{ detail: 'safe' }, { detail: 'safe' }] },
      });
      expect(failure.toJson()).toEqual(encoded);
    }),
  );

  const cycle: unknown[] = [];
  cycle.push(cycle);
  it.effect.each([
    { kind: 'class instance', value: new Date(0) },
    { kind: 'cycle', value: cycle },
    { kind: 'nonfinite number', value: Infinity },
  ])('withholds an unsafe $kind', ({ value }) =>
    Effect.gen(function* () {
      const Unsafe = ZerospinError.schema({
        code: 'unsafe',
        extra: Schema.Struct({ value: Schema.Unknown }),
      });
      expect(yield* encodeError(Unsafe.make({ extra: { value } }))).toEqual({
        _tag: 'ZerospinError',
        code: 'error-serialization-failed',
        message: 'The error could not be serialized.',
        status: null,
        extra: null,
      });
    }),
  );
});

describe('scoped errors', () => {
  const missing = {
    code: 'missing',
    extra: Schema.Struct({ id: Schema.String }),
  } as const;
  it.effect.each([
    { scope: 'contract', codec: ContractError.schema(missing) },
    { scope: 'actor', codec: ActorError.schema(missing) },
    { scope: 'aggregate', codec: AggregateError.schema(missing) },
  ])(
    'retains the $scope codec and rejects a missing scope',
    ({ scope, codec }) =>
      Effect.gen(function* () {
        const failure = codec.make({ extra: { id: 'row_one' } });
        const encoded = yield* encodeError(failure);
        expect(encoded).toEqual(failure.toJson());
        const decode = Schema.decodeUnknownSync(codec);
        expect(decode(encoded).scope).toBe(scope);
        expect(() => decode({ ...encoded, scope: undefined })).toThrow('scope');
      }),
  );
});
