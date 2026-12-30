import { makeServiceContractExtension } from '@zerospin/core/contracts/makeServiceContractExtension';
import { upgradeService } from '@zerospin/core/service/make/makeService';
import * as Effect from 'effect/Effect';

import { performReservationWorkV1 } from '../declarations/contracts/performReservationWorkV1.ts';
import { operatorV2 } from '../declarations/serviceActors/operatorV2.ts';

import { externalProbeLayer } from './externalProbeControls.ts';
import { probeReservationWorkDefinitionV2 } from './probeReservationWorkDefinitionV2.ts';
import { probeReservationWorkV2 } from './probeReservationWorkV2.ts';
import { reservationsSystemActorV3 } from './reservationsSystemActorV3.ts';
import { reservationsV1 } from './reservationsV1.ts';

export const reservationsV2 = upgradeService({
  version: 2,
  rebuildFrom: reservationsV1,
  layer: externalProbeLayer(2),
  extensions: {
    dispatchReservationProbe: null,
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
  actors: {
    system: reservationsSystemActorV3,
    operator: operatorV2,
  },

  contracts: {
    requestReservationUsername: null,
  },
  external: {
    probeReservedUser: null,
    failingProbe: null,
    probeReservationWork: probeReservationWorkV2,
  },
});
