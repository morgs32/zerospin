import { upgradeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

// oxlint-disable-next-line eslint/no-restricted-imports -- Reuse the Organization whose profiles are selected by Aggregate ID.
import { organization } from '../../../../../examples/team-chatroom/tests/selection/organizationV1.ts';
import { receiveCommandV1 } from '../../declarations/contracts/receiveCommandV1.ts';

export const organizationV2 = upgradeAggregate({
  branchFrom: organization,
  version: 2,
  contracts: { receiveCommand: receiveCommandV1 },
});
