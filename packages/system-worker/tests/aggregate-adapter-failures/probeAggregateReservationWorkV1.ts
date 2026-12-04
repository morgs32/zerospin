import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { defineAggregateExternalContract } from '@zerospin/core/contracts/defineAggregateExternalContract';
import { makeAggregateContractRelease } from '@zerospin/core/contracts/make/makeAggregateContractRelease';
import { makeAggregateExternalContractRelease } from '@zerospin/core/contracts/make/makeAggregateExternalContractRelease';
import { ContractError, makeZerospinError } from '@zerospin/error';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { requestAggregateExternalProbe } from './aggregateExternalProbeControls.ts';

export const recordAggregateProbe = makeAggregateContractRelease(
  defineAggregateContract('recordAggregateProbe'),
  {
    version: 1,
    payload: {
      reservationId: primitives.id({ abbreviation: 'rsv' }),
      observation: primitives.text(),
    },
    failures: {
      refused: ContractError.schema({ code: 'aggregate-probe-refused' }),
    },
    guard: ({ payload, failures }) =>
      payload.reservationId === 'rsv_refused'
        ? Effect.fail(failures.refused.make({ message: 'Probe refused' }))
        : Effect.void,
  },
);

export const probeAggregateReservationWorkDefinitionV1 =
  defineAggregateExternalContract({
    name: 'probeAggregateReservationWork',
    version: 1,
    payload: {
      reservationId: primitives.id({ abbreviation: 'rsv' }),
    },
    response: Schema.Unknown,
  });

export const retryAggregateProbe = makeAggregateContractRelease(
  defineAggregateContract('retryAggregateProbe'),
  {
    version: 1,
    payload: probeAggregateReservationWorkDefinitionV1.payload,
    operations: {
      probe: probeAggregateReservationWorkDefinitionV1.externalOperation,
    },
    program: ({ payload, operations }) => operations.probe({ payload }),
  },
);

export const probeAggregateReservationWorkV1 =
  makeAggregateExternalContractRelease(
    probeAggregateReservationWorkDefinitionV1,
    {
      request: ({ payload }) =>
        payload.reservationId === 'rsv_unavailable'
          ? Effect.fail(makeZerospinError('aggregate-probe-unavailable'))
          : requestAggregateExternalProbe(1, payload),
      onSuccess: {
        contract: recordAggregateProbe,
        payload: ({ payload }) => {
          if (payload.reservationId === 'rsv_mapper_failure') {
            throw new Error('Aggregate probe continuation mapper failed');
          }
          return {
            reservationId: payload.reservationId,
            observation: 'completed',
          };
        },
      },
      onFailure: {
        contract: retryAggregateProbe,
        payload: () => ({ reservationId: 'rsv_alternate' as const }),
      },
    },
  );
