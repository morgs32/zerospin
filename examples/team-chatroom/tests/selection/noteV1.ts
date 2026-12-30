import { defineModel, makeModel, modelId } from '@zerospin/sdk';

// oxlint-disable-next-line eslint/no-restricted-imports -- Search stores the ID of a Team Chatroom invitation.
import { teamInvitation } from '../../src/zerospin/models/teamInvitationV1.ts';

export const note = defineModel({ name: 'note', abbreviation: 'nte' });

export const noteV1 = makeModel({
  definition: note,
  version: 1,
  indexes: [],
  attributes: { invitationId: modelId({ model: teamInvitation }) },
});
