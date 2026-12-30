import { upgradeActor } from '@zerospin/core/actor/upgradeActor';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';

import { capabilityViewerV1 } from '../declarations/serviceActors/capabilityViewerV1.ts';

import { renewSelectedReservationV2 } from './renewSelectedReservationV2.ts';
export const capabilityViewerV2 = upgradeActor({
  from: capabilityViewerV1,
  version: 2,
  session: {
    initialize: props =>
      Effect.gen(function* () {
        const { executeCommand } = props;
        const outcome = yield* executeCommand({
          commandName: 'createReservation',
          contractVersion: 1,
          payload: { reservationId: 'rsv_initialized', expiresAt: 60000 },
        });
        if (outcome._tag === 'Failure') {
          return yield* makeZerospinError('reservation-initialization-failed');
        }
      }),
  },
  contracts: { renewSelectedReservation: renewSelectedReservationV2 },
});
