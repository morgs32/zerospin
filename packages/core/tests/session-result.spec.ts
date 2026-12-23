import { describe, expect, it } from '@effect/vitest';
import { makeSessionResult } from '@zerospin/core/aggregateSession/makeSessionResult';
import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeAggregateContractRelease } from '@zerospin/core/contracts/make/makeAggregateContractRelease';
import { ZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import { vi } from 'vitest';

describe('Session results', () => {
  it.effect.each(['instance' as const, 'wire' as const])(
    'preserves a declared refusal from a second error package copy (%s)',
    form =>
      Effect.gen(function* () {
        // Core retains its original constructor while the contract loads a second copy.
        vi.resetModules();
        const { ContractError } = yield* Effect.promise(
          () => import('@zerospin/error'),
        );
        const contract = makeAggregateContractRelease(
          defineAggregateContract('retryMessage'),
          {
            version: 1,
            payload: {},
            failures: {
              invalid: ContractError.schema({ code: 'message-send-invalid' }),
            },
          },
        );
        const refusal = contract.failures.invalid.make();
        expect(refusal).not.toBeInstanceOf(ZerospinError);

        const failure = { instance: refusal, wire: refusal.toJson() }[form];
        const result = yield* makeSessionResult(contract)(Effect.fail(failure));
        expect(result).toMatchObject({
          _tag: 'Failure',
          failure: { scope: 'contract', code: 'message-send-invalid' },
        });
      }),
  );
});
