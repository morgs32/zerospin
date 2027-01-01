import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContinuation } from '@zerospin/core/contracts/make/makeContinuation';
import * as Effect from 'effect/Effect';

import { ExternalProbe } from '../../../../tests/support/controlledExternalProbe.ts';

import { probeReservedUserDefinitionV1 } from './probeReservedUserDefinitionV1.ts';
import { reservationSettlementV1 } from './reservationSettlementV1.ts';

export const finishReservedProbeV1 = makeContinuation({
  definition: defineServiceContract('finishReservedProbe'),
  version: 1,
  continues: probeReservedUserDefinitionV1,
  models: {},
  operations: { create: reservationSettlementV1.operations.create },
  program: Effect.fn(function* ({ commandId, payload, outcome, operations }) {
    const { version } = yield* ExternalProbe;
    return yield* operations.create({
      resourceId: `rst_external_${payload.reservationId}`,
      attributes: {
        commandId,
        value:
          outcome._tag === 'Success'
            ? `${outcome.success} on reservations@${version}`
            : outcome.failure.code,
      },
    });
  }),
});
