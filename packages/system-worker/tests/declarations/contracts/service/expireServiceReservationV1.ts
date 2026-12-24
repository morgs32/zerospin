import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeServiceAgentContractRelease } from '@zerospin/core/contracts/make/makeServiceAgentContractRelease';
import { ContractError } from '@zerospin/error';
import * as Effect from 'effect/Effect';

import {
  agentReservation,
  agentReservationV1,
} from '../../models/agentReservationV1.ts';

export const expireServiceReservationV1 = makeServiceAgentContractRelease(
  defineServiceContract('expireServiceReservation'),
  {
    version: 1,
    resource: agentReservation,
    models: {
      agentReservation: {
        model: agentReservationV1,
        fields: ['expiresAt'],
      },
    },
    failures: {
      notSelected: ContractError.schema({ code: 'reservation-not-selected' }),
    },
    program: Effect.fn(function* ({ payload, db, failures }) {
      const selected = yield* db.findFirst(agentReservationV1, {
        where: { id: { eq: payload.resourceId } },
      });
      if (selected?.expiresAt !== payload.dueAt) {
        return yield* failures.notSelected.make({
          message: 'Reservation is absent or its expiry changed',
        });
      }
    }),
  },
);
