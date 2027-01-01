import { upgradeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { organization } from '../selection/organizationV1.ts';

import { confirmDrainV1 } from './confirmDrainV1.ts';
import { requestDrainV1 } from './requestDrainV1.ts';

export const organizationV2 = upgradeAggregate({
  branchFrom: organization,
  version: 2,
  contracts: { requestDrain: requestDrainV1 },
  external: { confirmDrain: confirmDrainV1 },
});
