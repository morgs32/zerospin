import { makeExternalContract } from '@zerospin/core/contracts/make/makeExternalContract';
import * as Effect from 'effect/Effect';

import { recordSentCounter } from './recordSentCounterV1.ts';
import { external } from './sendCounterDefinitionV1.ts';

export const sendCounter = makeExternalContract({
  definition: external,
  request: () => Effect.succeed('ok'),
  onSuccess: { contract: recordSentCounter, payload: ({ payload }) => payload },
  onFailure: { contract: recordSentCounter, payload: ({ payload }) => payload },
});
