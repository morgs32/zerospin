import { upgradeContract } from '@zerospin/core/contracts/make/upgradeContract';
import { primitives } from '@zerospin/shapes';
import { once } from 'es-toolkit';

import { performReservationWorkV2 } from './performReservationWorkV2.ts';

// Emulate a declaration from untyped code that omitted the required adapter.
const upgradeWithoutDown = new Proxy(upgradeContract, {
  apply(upgrade, receiver, [input]) {
    Reflect.deleteProperty(input, 'down');
    return Reflect.apply(upgrade, receiver, [input]);
  },
});

export const registerReservationWorkV3 = once(() =>
  upgradeWithoutDown({
    from: performReservationWorkV2,
    version: 3,
    payload: { expiresAt: null, until: primitives.integer() },
    up: ({ payload: { expiresAt, ...payload } }) => ({
      ...payload,
      until: expiresAt,
    }),
    down: ({ payload: { until, ...payload } }) => ({
      ...payload,
      expiresAt: until,
    }),
    program: ({ operations, payload }) =>
      operations.createReservation({
        resourceId: payload.reservationId,
        attributes: { expiresAt: payload.until },
      }),
  }),
);
