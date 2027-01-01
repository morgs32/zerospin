import type { AdapterRefused } from '@zerospin/core/contracts/AdapterRefused';
import { upgradeContract } from '@zerospin/core/contracts/make/upgradeContract';
import type { IContractInput } from '@zerospin/core/contracts/types';

import { performReservationWorkV1 } from '../declarations/contracts/performReservationWorkV1.ts';

type IWorkPayload = IContractInput<
  typeof performReservationWorkV1.payload
>['payload'];
export const workAdapter = {
  down: (payload: IWorkPayload): IWorkPayload | typeof AdapterRefused =>
    payload,
};

export const performReservationWorkV2 = upgradeContract({
  from: performReservationWorkV1,
  version: 2,
  down: ({ payload }) => workAdapter.down(payload),
});
