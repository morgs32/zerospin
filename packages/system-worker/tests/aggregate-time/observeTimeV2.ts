import { upgradeAggregateContractRelease } from '@zerospin/core/contracts/make/upgradeAggregateContractRelease';
import * as Effect from 'effect/Effect';

import { makeTimeProbe } from '../command-evaluation-clock/evaluationClock.ts';

import { observeTimeV1 } from './observeTimeV1.ts';

export const evaluation = makeTimeProbe();

export const observeTimeV2 = upgradeAggregateContractRelease(observeTimeV1, {
  version: 2,
  up: () => evaluation.sample('adapter').pipe(Effect.as({})),
  guard: () => evaluation.sample('guard').pipe(Effect.asVoid),
  program: () => evaluation.sample('program'),
});
