import { upgradeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

// oxlint-disable-next-line eslint/no-restricted-imports -- Exercise the owning example's real membership command.
import { addTeamMemberV1 } from '../../src/zerospin/contracts/addTeamMemberV1.ts';
import { organization } from '../selection/organizationV1.ts';

export const organizationV2 = upgradeAggregate({
  branchFrom: organization,
  version: 2,
  contracts: { addTeamMember: addTeamMemberV1 },
});
