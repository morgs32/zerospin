import { AdapterRefused } from '@zerospin/core/contracts/AdapterRefused';
import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { upgradeContract } from '@zerospin/core/contracts/make/upgradeContract';
import { primitives } from '@zerospin/shapes';

export function payloadAdapterSignatures() {
  const from = makeContract({
    definition: defineServiceContract('measure'),
    version: 1,
    payload: { count: primitives.number() },
  });
  const payload = { count: primitives.text() };
  const down = (): typeof AdapterRefused => AdapterRefused;

  // @ts-expect-error The original numeric count cannot serve as a string without an up adapter.
  upgradeContract({ from, version: 2, payload, down });

  upgradeContract({
    from,
    version: 2,
    payload,
    down,
    // @ts-expect-error The receiving payload declares only count.
    up: ({ payload: source }) => ({
      count: String(source.count),
      surplus: true,
    }),
  });
  upgradeContract({
    from,
    version: 2,
    payload,
    down,
    up: ({ payload: source }) => ({ count: String(source.count) }),
  });
}
