import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeServiceContractRelease } from '@zerospin/core/contracts/make/makeServiceContractRelease';
import * as Effect from 'effect/Effect';

// A matching name on a separate lineage cannot handle the v1 payload.
export const recordReservationObservationV2 = makeServiceContractRelease(
  defineServiceContract('recordReservationObservation'),
  {
    version: 2,
    payload: {},
    program: () => Effect.die('Unexpected observation'),
  },
);
