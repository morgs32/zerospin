import { expect, it } from '@effect/vitest';
import { AdapterRefused } from '@zerospin/core/contracts/AdapterRefused';
import { adaptPayload } from '@zerospin/core/contracts/decodeAndAdaptPayload/adaptPayload/adaptPayload';
import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { upgradeContract } from '@zerospin/core/contracts/make/upgradeContract';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import { vi } from 'vitest';

it.effect.each([
  { fromVersion: 1, toVersion: 2, identity: { userId: 'reader' } },
  { fromVersion: 2, toVersion: 1, identity: undefined },
] as const)(
  'preserves explicit payload adapter refusal from $fromVersion to $toVersion',
  ({ fromVersion, toVersion, identity }) =>
    Effect.gen(function* () {
      const original = makeContract({
        definition: defineServiceContract('versionedCommand'),
        version: 1,
        payload: { name: primitives.text() },
      });
      const up = vi.fn((): typeof AdapterRefused => AdapterRefused);
      const down = vi.fn((): typeof AdapterRefused => AdapterRefused);
      const upgraded = upgradeContract({
        from: original,
        version: 2,
        up,
        down,
      });
      const payload = { name: 'original' };
      const refusal = yield* adaptPayload(upgraded, {
        fromVersion,
        toVersion,
        payload,
        identity,
      }).pipe(Effect.flip);
      expect(refusal).toBe(AdapterRefused);
      const adapter = fromVersion === 1 ? up : down;
      expect(adapter).toHaveBeenCalledExactlyOnceWith(
        identity === undefined ? { payload } : { payload, identity },
      );
    }),
);
