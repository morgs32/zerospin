import { Unrecorded } from '@zerospin/core/actor/Unrecorded';
import { upgradeActor } from '@zerospin/core/actor/upgradeActor';

import { employeeV2 } from './employeeV2.ts';

export const employeeV3 = upgradeActor({
  from: employeeV2,
  up: {
    identity: ({ employeeId, organizationId }) => ({
      employeeId,
      organizationId:
        organizationId === Unrecorded
          ? Unrecorded
          : organizationId.toLowerCase(),
    }),
  },
});
