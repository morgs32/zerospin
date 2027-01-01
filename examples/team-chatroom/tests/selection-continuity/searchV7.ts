import { upgradeService } from '@zerospin/sdk/server';

import { searchV1 } from './searchV1.ts';
import { searchV3 } from './searchV3.ts';

export const searchV7 = upgradeService({
  rebuildFrom: searchV1,
  version: 7,
  subscriptions: searchV3.subscriptions,
});
