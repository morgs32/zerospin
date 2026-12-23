import { makeCommandOperation } from '@zerospin/core/contracts/makeCommandOperation';
import type { IContractProgramInput } from '@zerospin/core/contracts/types';
import type { IInferCommandPayload } from '@zerospin/core/models/types';
import { ContractError } from '@zerospin/error';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';

import { accountAggregate } from '../declarations/aggregates/accountAggregate.ts';
import { createReservationV1 } from '../declarations/contracts/createReservationV1.ts';
import { receiveCommandV1 } from '../declarations/contracts/receiveCommandV1.ts';
import { reservationService } from '../declarations/services/reservationService.ts';

const dispatchPayload = {
  reservationId: primitives.id({ abbreviation: 'rsv' }),
  expiresAt: primitives.integer(),
  aggregateId: primitives.text(),
};
const dispatchOperations = {
  createReservation: makeCommandOperation({
    destination: { service: reservationService, version: 2 },
    contract: createReservationV1,
  }),
  receiveCommand: makeCommandOperation({
    destination: { aggregate: accountAggregate, version: 2 },
    contract: receiveCommandV1,
  }),
};

const failures = {
  refused: ContractError.schema({ code: 'dispatch-work-refused' }),
};
type IDispatch = IContractProgramInput<
  {
    payload: IInferCommandPayload<typeof dispatchPayload>;
    failures: typeof failures;
  },
  typeof dispatchOperations
>;

export const dispatchWork = {
  payload: dispatchPayload,
  operations: dispatchOperations,
  failures,
  program: Effect.fn(function* (props: IDispatch) {
    const {
      payload: { reservationId, expiresAt, aggregateId },
      operations,
      failures,
    } = props;
    yield* operations.createReservation({
      payload: { reservationId, expiresAt },
    });
    yield* operations.receiveCommand({ aggregateId, payload: {} });
    if (expiresAt === -1) {
      return yield* failures.refused.make({
        message: 'Source refused dispatch',
      });
    }
  }),
};
