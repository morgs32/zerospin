import { upgradeModel } from '@zerospin/sdk';

// oxlint-disable-next-line eslint/no-restricted-imports -- Change only the version of Team's invitation model.
import { teamInvitationV1 } from '../../src/zerospin/models/teamInvitationV1.ts';

export const teamInvitationV2 = upgradeModel({
  from: teamInvitationV1,
  version: 2,
  attributes: {},
});
