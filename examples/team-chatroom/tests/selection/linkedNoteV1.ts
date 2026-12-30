import { makeModel, modelRef } from '@zerospin/sdk';

// oxlint-disable-next-line eslint/no-restricted-imports -- Attempt a foreign key to the same Team Chatroom invitation.
import { teamInvitation } from '../../src/zerospin/models/teamInvitationV1.ts';

import { note } from './noteV1.ts';

export const linkedNoteV1 = makeModel({
  definition: note,
  version: 1,
  indexes: [],
  attributes: {
    invitationId: modelRef({
      model: teamInvitation,
      relation: 'invitation',
      inverse: 'notes',
    }),
  },
});
