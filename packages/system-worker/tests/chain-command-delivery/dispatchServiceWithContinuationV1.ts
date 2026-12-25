import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { makeCommandOperation } from '@zerospin/core/contracts/makeCommandOperation';
import { makeServiceContractExtension } from '@zerospin/core/contracts/makeServiceContractExtension';
import { primitives } from '@zerospin/shapes';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';

import { reservationService } from '../declarations/services/reservationService.ts';

import { completeReservation } from './completeReservationV1.ts';
import { confirmReservation } from './confirmReservationV1.ts';
import { recordReservationRefusal } from './recordReservationRefusalV1.ts';

export const offsetPayloadBuildPrefix = 'chain-delivery/offset-payload-build/';
const reserve = makeCommandOperation({
  destination: { service: reservationService, version: 2 },
  contract: confirmReservation,
  onSuccess: {
    contract: completeReservation,
    payload: Effect.fn('completeReservation.payload')(({ payload, success }) =>
      Effect.succeed({ ...payload, confirmation: success }),
    ),
  },
  onFailure: {
    contract: recordReservationRefusal,
    payload: Effect.fn('recordReservationRefusal.payload')(
      ({ payload, failure }) =>
        Effect.succeed({ ...payload, failureCode: failure.code }),
    ),
  },
});
const reserveWithOffset = makeCommandOperation({
  destination: reserve.destination,
  contract: reserve.contract,
  onSuccess: {
    contract: completeReservation,
    payload: Effect.fn('reserveWithOffset.payload')(function* ({
      payload,
      success,
    }) {
      yield* Effect.promise(() =>
        env.BUCKET.put(
          offsetPayloadBuildPrefix + crypto.randomUUID(),
          String(payload.expiresAt),
        ),
      );
      return {
        ...payload,
        confirmation: success + (payload.expiresAt === 60_001 ? 0.5 : 1),
      };
    }),
  },
  onFailure: {
    contract: recordReservationRefusal,
    payload: Effect.fn('recordReservationRefusal.payload')(
      ({ payload, failure }) =>
        Effect.succeed({ ...payload, failureCode: failure.code }),
    ),
  },
});
export const dispatchWithContinuation = makeContract({
  definition: defineServiceContract('dispatchWithContinuation'),
  version: 1,
  payload: {
    reservationId: primitives.id({ abbreviation: 'rsv' }),
    expiresAt: primitives.integer(),
  },
  operations: { reserve },
  program: Effect.fn(function* ({ payload, operations }) {
    if (payload.expiresAt <= 0) yield* operations.reserve({ payload });
  }),
});
export const dispatchOffset = makeServiceContractExtension(
  dispatchWithContinuation,
  {
    models: {},
    operations: { reserveWithOffset },
    program: Effect.fn(function* ({ payload, operations }) {
      if (payload.expiresAt > 0) {
        yield* operations.reserveWithOffset({ payload });
      }
    }),
  },
);
