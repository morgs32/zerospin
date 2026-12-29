import { aggregateSelectionModels } from '@zerospin/sdk';

import { invitationDirectoryModels } from './invitationDirectoryModels.ts';

export const teamInvitations = aggregateSelectionModels(
  'teamInvitations',
  invitationDirectoryModels,
);
