import { upgradeContract } from '@zerospin/core/contracts/make/upgradeContract';
import * as Effect from 'effect/Effect';

import { makeTimeProbe } from '../command-evaluation-clock/evaluationClock.ts';
import { recordClockObservation } from '../command-evaluation-clock/recordClockObservation.ts';

import { observeTimeV1 } from './observeTimeV1.ts';

export const evaluation = makeTimeProbe();

export const observeTimeV2 = upgradeContract({
  from: observeTimeV1,
  version: 2,
  up: () => evaluation.sample('adapter').pipe(Effect.as({})),
  down: ({ payload }) => Effect.succeed(payload),
  guard: () => evaluation.sample('guard').pipe(Effect.asVoid),
  program: ({ db, operations }) =>
    evaluation
      .sample('program')
      .pipe(
        Effect.flatMap(time =>
          recordClockObservation({ db, operations, time }),
        ),
      ),
});
