import { upgradeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

// oxlint-disable-next-line eslint/no-restricted-imports -- Reuse the Organization whose profiles are selected by Aggregate ID.
import { organization } from '../../../../../examples/team-chatroom/tests/selection/organizationV1.ts';

import { organizationSystemV2 } from './organizationSystemV2.ts';

export const organizationV2 = upgradeAggregate({
  branchFrom: organization,
  version: 2,
  actors: { system: organizationSystemV2 },
});
