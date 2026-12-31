import { upgradeService } from '@zerospin/core/service/make/makeService';

import type { makeServiceShopV1 } from './serviceShopV1.ts';

export function makeServiceShopV2(
  shopV1: ReturnType<typeof makeServiceShopV1>,
) {
  return upgradeService({
    rebuildFrom: shopV1,
    version: 2,
    contracts: { checkout: null },
  });
}
