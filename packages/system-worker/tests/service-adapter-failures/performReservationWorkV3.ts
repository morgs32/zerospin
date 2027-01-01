import {
  constructUpgradedContractRelease,
  isOrdinaryContract,
  isServiceContract,
} from '@zerospin/core/contracts/make/constructContractRelease';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import { once } from 'es-toolkit';

import { performReservationWorkV2 } from './performReservationWorkV2.ts';

// Untyped releases can omit the down adapter. Replay must reject that case
// before executing a program or changing materialized state.
export const registerReservationWorkV3 = once(() => {
  const release = constructUpgradedContractRelease(performReservationWorkV2, {
    version: 3,
    payload: { expiresAt: null, until: primitives.integer() },
    program: () => Effect.die('Unexpected V3 program call'),
  });
  if (!isServiceContract(release) || !isOrdinaryContract(release)) {
    throw new Error('Expected an ordinary Service contract');
  }
  return release;
});
