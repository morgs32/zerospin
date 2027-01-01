import { upgradeContract } from '@zerospin/core/contracts/make/upgradeContract';
import type {
  IContractInput,
  IPayloadAdapterInput,
} from '@zerospin/core/contracts/types';
import { primitives } from '@zerospin/shapes';

import { performReservationWorkV2 } from './performReservationWorkV2.ts';

export function checkPayloadShapeUpgrade() {
  const changes = {
    from: performReservationWorkV2,
    version: 3,
    payload: { reason: primitives.text() },
    up: ({
      payload,
    }: IPayloadAdapterInput<
      IContractInput<typeof performReservationWorkV2.payload>['payload']
    >) => ({ ...payload, reason: 'extension' }),
  } as const;
  // @ts-expect-error A typed upgrade must supply a down adapter for the added field.
  upgradeContract(changes);
  upgradeContract({
    ...changes,
    down: ({ payload: { reservationId, expiresAt, mode } }) => ({
      reservationId,
      expiresAt,
      mode,
    }),
  });
}
