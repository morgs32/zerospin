import type { IContractReadDb } from '@zerospin/core/contracts/make/makeContractReadDb';
import type { IProjectedReadModels } from '@zerospin/core/contracts/readProjection';
import type { IContractProgramInput } from '@zerospin/core/contracts/types';
import * as Effect from 'effect/Effect';

import { clockObservationV1 } from './clockObservationV1.ts';

export const observationModels = {
  clockObservation: { model: clockObservationV1, fields: ['time'] },
} as const;
export const observationOperations = {
  create: clockObservationV1.operations.create,
  update: clockObservationV1.operations.update,
};
export const recordClockObservation = Effect.fn('recordClockObservation')(
  function* ({
    db,
    operations,
    time,
  }: IContractProgramInput<
    {
      db: IContractReadDb<IProjectedReadModels<typeof observationModels>>;
      time: number;
    },
    typeof observationOperations
  >) {
    const resourceId = 'obs_latest';
    const row = yield* db.findFirst(clockObservationV1, {
      where: { id: resourceId },
    });
    const attributes = { time };
    if (row) yield* operations.update({ resourceId, attributes });
    else yield* operations.create({ resourceId, attributes });
    return time;
  },
);
