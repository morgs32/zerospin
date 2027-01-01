import { makeExternalContract } from '@zerospin/core/contracts/make/makeExternalContract';
import * as Effect from 'effect/Effect';

import { confirmDrainDefinitionV1 } from './confirmDrainDefinitionV1.ts';
import { recordDrainV1 } from './recordDrainV1.ts';

export const confirmDrainV1 = makeExternalContract({
  definition: confirmDrainDefinitionV1,
  request: () => Effect.succeed('confirmed' as const),
  continuation: recordDrainV1,
});
