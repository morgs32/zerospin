import { defineService } from '@zerospin/core/service/defineService';
import { makeService } from '@zerospin/core/service/make/makeService';

import type { makeServiceCheckoutV1 } from './serviceCheckoutV1.ts';

export function makeServiceShopV1(
  checkout: ReturnType<typeof makeServiceCheckoutV1>,
) {
  return makeService({
    definition: defineService({ name: 'shop' }),
    version: 1,
    models: {},
    contracts: { checkout },
  });
}
