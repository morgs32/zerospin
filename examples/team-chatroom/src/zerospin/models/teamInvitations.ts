import * as sdk from '@zerospin/sdk';

import { team } from '../team.ts';

import { publishedInvitationV1 } from './publishedInvitationV1.ts';

export const teamInvitations = sdk.importAggregateSelection({
  aggregate: team,
  aggregateVersion: 2,
  actorName: 'invitationDirectory',
  actorVersion: 1,
  model: publishedInvitationV1,
});
