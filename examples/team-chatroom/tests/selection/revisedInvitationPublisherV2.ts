import { makeQueryDbVersion } from '@zerospin/sdk';
import { upgradeActor } from '@zerospin/sdk/server';

// oxlint-disable-next-line eslint/no-restricted-imports -- Keep the same selection when adopting the new model.
import { invitationPublisherV1 } from '../../src/zerospin/actors/invitationPublisherV1.ts';

import { teamInvitationV2 } from './teamInvitationV2.ts';

const db = makeQueryDbVersion({ models: { teamInvitation: teamInvitationV2 } });
export const revisedInvitationPublisherV2 = upgradeActor({
  from: invitationPublisherV1,
  db,
  exposedModels: { teamInvitation: teamInvitationV2 },
  selections: { teamInvitation: db.findMany(teamInvitationV2) },
});
