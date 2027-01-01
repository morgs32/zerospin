import { upgradeContract } from '@zerospin/sdk';

import { sendDuringGapV1 } from './sendDuringGapV1.ts';
import { requireUsername, sendMessageV1 } from './sendMessageV1.ts';

export const sendDuringGapV2 = upgradeContract({
  from: sendDuringGapV1,
  version: 2,
  failures: sendMessageV1.failures,
  models: sendMessageV1.models,
  guard: requireUsername,
});
