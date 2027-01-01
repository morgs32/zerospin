import { upgradeAggregate } from '@zerospin/sdk/server';

// oxlint-disable-next-line eslint/no-restricted-imports -- Team@3 takes scheduling while Users remains pinned to the actual Team@2 publisher.
import { teamV2 } from '../../../../examples/team-chatroom/src/zerospin/teamV2.ts';

export const teamV3 = upgradeAggregate({
  branchFrom: teamV2,
  version: 3,
  scheduledContracts: teamV2.scheduledContracts,
  onEvaluatedCommand: teamV2.onEvaluatedCommand,
});
