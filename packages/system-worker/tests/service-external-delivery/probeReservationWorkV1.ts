import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { defineServiceExternalContract } from '@zerospin/core/contracts/defineServiceExternalContract';
import { makeServiceContractRelease } from '@zerospin/core/contracts/make/makeServiceContractRelease';
import { makeServiceExternalContractRelease } from '@zerospin/core/contracts/make/makeServiceExternalContractRelease';
import { ContractError } from '@zerospin/error';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { reservationV1 } from '../declarations/models/reservationV1.ts';

import {
  ExternalProbe,
  externalProbeFailurePayloadBuilds,
  externalProbePayloadBuilds,
  requestExternalProbe,
} from './externalProbeControls.ts';
import { usersV1 } from './usersV1.ts';

export const probeReservationWorkDefinitionV1 = defineServiceExternalContract({
  name: 'probeReservationWork',
  version: 1,
  payload: {
    reservationId: primitives.id({ abbreviation: 'rsv' }),
    userId: primitives.id({ abbreviation: 'usr', nullable: true }),
    mode: primitives.enum({
      values: ['success', 'failure', 'invalid-response', 'held'],
    }),
  },
  response: Schema.Unknown,
});

export const requestReservationUsername = makeServiceContractRelease(
  defineServiceContract('requestReservationUsername'),
  {
    version: 1,
    payload: {
      reservationId: primitives.id({ abbreviation: 'rsv' }),
      userId: primitives.id({ abbreviation: 'usr' }),
    },
    operations: { probe: probeReservationWorkDefinitionV1.externalOperation },
    program: ({ operations, payload }) =>
      operations.probe({ payload: { ...payload, mode: 'success' } }),
  },
);

export const completeReservationProbe = makeServiceContractRelease(
  defineServiceContract('completeReservationProbe'),
  {
    version: 1,
    payload: {
      reservationId: primitives.id({ abbreviation: 'rsv' }),
      observation: primitives.text(),
    },
  },
);

export const probeReservationWorkV1 = makeServiceExternalContractRelease(
  probeReservationWorkDefinitionV1,
  {
    serviceApis: { users: { release: usersV1, methods: ['findUsername'] } },
    request: Effect.fn(function* ({ payload, serviceApis }) {
      const { version } = yield* ExternalProbe;
      const { reservationId, mode, userId } = payload;
      const response = yield* requestExternalProbe(version, {
        reservationId,
        mode,
      });
      if (userId === null) return response;
      return yield* serviceApis.users.findUsername({
        userId,
        aggregateId: reservationId,
      });
    }),
    onSuccess: {
      contract: completeReservationProbe,
      payload: ({ payload, response }) => {
        externalProbePayloadBuilds.push(payload.reservationId);
        if (payload.reservationId === 'rsv_mapper_failure') {
          throw new Error('Cannot map reservation probe result');
        }
        return {
          reservationId: payload.reservationId,
          observation:
            payload.userId === null
              ? 'completed'
              : Schema.decodeUnknownSync(Schema.String)(response),
        };
      },
    },
    onFailure: {
      contract: completeReservationProbe,
      payload: ({ payload, failure }) => {
        externalProbeFailurePayloadBuilds.push(payload.reservationId);
        return {
          reservationId: payload.reservationId,
          observation: failure.code,
        };
      },
    },
  },
);

export const recordFailedProbeV1 = makeServiceContractRelease(
  defineServiceContract('recordFailedProbe'),
  {
    version: 1,
    payload: { reservationId: primitives.id({ abbreviation: 'rsv' }) },
    operations: { create: reservationV1.operations.create },
    program: Effect.fn('recordFailedProbe')(function* (props) {
      const { payload, operations } = props;
      yield* operations.create({
        resourceId: payload.reservationId,
        attributes: { expiresAt: 999 },
      });
    }),
  },
);

export const rejectProbeObservation = makeServiceContractRelease(
  defineServiceContract('rejectProbeObservation'),
  {
    version: 1,
    payload: { reservationId: primitives.id({ abbreviation: 'rsv' }) },
    failures: {
      rejected: ContractError.schema({ code: 'fixture-continuation-failed' }),
    },
    program: ({ failures }) =>
      Effect.fail(
        failures.rejected.make({ message: 'fixture continuation failed' }),
      ),
  },
);

export const failingProbeDefinition = defineServiceExternalContract({
  name: 'failingProbe',
  version: 1,
  payload: { reservationId: primitives.id({ abbreviation: 'rsv' }) },
  response: Schema.String,
});
export const failingProbeV1 = makeServiceExternalContractRelease(
  failingProbeDefinition,
  {
    request: () => Effect.succeed('received'),
    onSuccess: {
      contract: rejectProbeObservation,
      payload: ({ payload }) => ({ reservationId: payload.reservationId }),
    },
    onFailure: {
      contract: recordFailedProbeV1,
      payload: ({ payload }) => ({ reservationId: payload.reservationId }),
    },
  },
);
