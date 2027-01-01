import { makeServiceContractExtension } from '@zerospin/core/contracts/makeServiceContractExtension';
import { upgradeService } from '@zerospin/core/service/make/makeService';
import * as Effect from 'effect/Effect';

import { performReservationWorkV1 } from '../declarations/contracts/performReservationWorkV1.ts';
import { operatorV2 } from '../declarations/serviceActors/operatorV2.ts';

import { dispatchReservationProbeV2 } from './dispatchReservationProbeV2.ts';
import { externalProbeLayer } from './externalProbeControls.ts';
import { failingProbeExtensionV2, failingProbeV2 } from './failingProbeV2.ts';
import { probeActivityV1 } from './probeActivityV1.ts';
import { probeReservationWorkDefinitionV2 } from './probeReservationWorkDefinitionV2.ts';
import { probeReservationWorkV2 } from './probeReservationWorkV2.ts';
import {
  recordFailedProbeExtensionV2,
  recordFailedProbeV2,
} from './recordFailedProbeV2.ts';
import { reservationsV1 } from './reservationsV1.ts';

export const reservationsV2 = upgradeService({
  version: 2,
  rebuildFrom: reservationsV1,
  models: { probeActivity: probeActivityV1 },
  layer: externalProbeLayer(2),
  extensions: {
    dispatchReservationProbe: null,
    failingProbe: failingProbeExtensionV2,
    recordFailedProbe: recordFailedProbeExtensionV2,
    performReservationWork: makeServiceContractExtension(
      performReservationWorkV1,
      {
        models: {},
        operations: {
          probe: probeReservationWorkDefinitionV2.externalOperation,
        },
        program: Effect.fn(function* ({ payload, operations }) {
          if (payload.mode !== 'noop') return;
          yield* operations.probe({
            payload: {
              reservationId: payload.reservationId,
              mode: payload.expiresAt > 0 ? 'success' : 'failure',
            },
          });
        }),
      },
    ),
  },
  api: reservationsV1.api,
  actors: {
    operator: operatorV2,
  },

  contracts: {
    dispatchReservationProbe: dispatchReservationProbeV2,
    requestReservationUsername: null,
    recordFailedProbe: recordFailedProbeV2,
    failingProbe: failingProbeV2,
  },
  external: {
    probeReservedUser: null,
    failingProbe: null,
    probeReservationWork: probeReservationWorkV2,
  },
});
