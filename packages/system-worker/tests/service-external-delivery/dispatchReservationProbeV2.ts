import { upgradeContract } from '@zerospin/core/contracts/make/upgradeContract';
import { prefixId } from '@zerospin/core/models/prefixId';
import * as Effect from 'effect/Effect';

import { dispatchReservationProbeV1 } from './dispatchReservationProbeV1.ts';
import { probeActivityV1 } from './probeActivityV1.ts';

export const dispatchReservationProbeV2 = upgradeContract({
  from: dispatchReservationProbeV1,
  version: 2,
  models: { probeActivity: { model: probeActivityV1, fields: ['state'] } },
  operations: { record: probeActivityV1.operations.create },
  program: Effect.fn(function* ({ db, operations, payload }) {
    const resourceId = prefixId(probeActivityV1, payload.reservationId);
    const observed = yield* db.findFirst(probeActivityV1, {
      where: { id: resourceId },
    });
    if (observed) return;
    yield* operations.record({
      resourceId,
      attributes: { state: 'dispatch-withdrawn' },
    });
  }),
});
