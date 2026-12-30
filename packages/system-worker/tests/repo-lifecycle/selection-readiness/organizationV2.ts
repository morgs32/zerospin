import { upgradeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

// oxlint-disable-next-line eslint/no-restricted-imports -- Verify readiness by executing the Organization's existing membership command.
import { addTeamMemberV1 } from '../../../../../examples/team-chatroom/src/zerospin/contracts/addTeamMemberV1.ts';
// oxlint-disable-next-line eslint/no-restricted-imports -- Reuse the Organization whose profiles are selected by Aggregate ID.
import { organization } from '../../../../../examples/team-chatroom/tests/selection/organizationV1.ts';

export const organizationV2 = upgradeAggregate({
  branchFrom: organization,
  version: 2,
  contracts: { addTeamMember: addTeamMemberV1 },
});
