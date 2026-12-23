import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeAggregateAgentContractRelease } from '@zerospin/core/contracts/make/makeAggregateAgentContractRelease';
import { ContractError } from '@zerospin/error';
import * as Effect from 'effect/Effect';

import {
  agentReservation,
  agentReservationV1,
} from '../../models/agentReservationV1.ts';

export const expireScheduledReservationV1 = makeAggregateAgentContractRelease(
  defineAggregateContract('expireScheduledReservation'),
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
