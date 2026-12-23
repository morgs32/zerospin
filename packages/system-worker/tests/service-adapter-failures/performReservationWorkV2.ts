import type { DownAdapterRefused } from '@zerospin/core/contracts/DownAdapterRefused';
import { upgradeServiceContractRelease } from '@zerospin/core/contracts/make/upgradeServiceContractRelease';
import type { IContractInput } from '@zerospin/core/contracts/types';
import type { IAnyError } from '@zerospin/error';
import * as Effect from 'effect/Effect';

import { performReservationWorkV1 } from '../declarations/contracts/performReservationWorkV1.ts';

type IWorkPayload = IContractInput<
  typeof performReservationWorkV1.payload
>['payload'];
export const workAdapter = {
  down: (
    payload: IWorkPayload,
  ): Effect.Effect<IWorkPayload | typeof DownAdapterRefused, IAnyError> =>
    Effect.succeed(payload),
};

export const performReservationWorkV2 = upgradeServiceContractRelease(
  performReservationWorkV1,
  {
    version: 2,
    down: ({ payload }) => workAdapter.down(payload),
  },
);
