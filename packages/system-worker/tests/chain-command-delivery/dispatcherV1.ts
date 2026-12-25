import { makeService } from '@zerospin/core/service/make/makeService';

import { completeReservation } from './completeReservationV1.ts';
import {
  dispatchOffset,
  dispatchWithContinuation,
} from './dispatchServiceWithContinuationV1.ts';
import { dispatchServiceWorkV1 } from './dispatchServiceWorkV1.ts';
import { recordReservationRefusal } from './recordReservationRefusalV1.ts';

export const dispatcherV1 = makeService({
  definition: { name: 'dispatcher' },
  version: 1,
  models: {},
  actors: {},
  extensions: { dispatchWithContinuation: dispatchOffset },
  system: { dispatchWork: dispatchServiceWorkV1, dispatchWithContinuation },
  external: {},
  contracts: { completeReservation, recordReservationRefusal },
});
