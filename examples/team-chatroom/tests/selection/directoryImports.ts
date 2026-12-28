import { importAggregateSelection } from '@zerospin/sdk';

/* oxlint-disable eslint/no-restricted-imports -- Pin Users to the published Team directory. */
import { membershipV1 } from '../../src/zerospin/models/membershipV1.ts';
import { publishedInvitationV1 } from '../../src/zerospin/models/publishedInvitationV1.ts';
import { team } from '../../src/zerospin/team.ts';
/* oxlint-enable eslint/no-restricted-imports */

const source = {
  aggregate: team,
  aggregateVersion: 2,
  actorName: 'directory',
  actorVersion: 1,
  namespace: 'directory',
};
export const membership = importAggregateSelection({
  ...source,
  model: membershipV1,
});
export const teamInvitation = importAggregateSelection({
  ...source,
  model: publishedInvitationV1,
});
