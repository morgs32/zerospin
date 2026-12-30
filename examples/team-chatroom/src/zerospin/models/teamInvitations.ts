import { aggregateSelectionModels } from '@zerospin/sdk';

import { teamInvitationV1 } from './teamInvitationV1.ts';

export const teamInvitations = aggregateSelectionModels('teamInvitations', {
  teamInvitation: teamInvitationV1,
});
