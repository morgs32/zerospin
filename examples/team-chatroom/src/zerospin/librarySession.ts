import { makeAggregateSessionDefinition } from '@zerospin/browser';

import { memberIdentity } from './memberIdentity.ts';
import { assetV1 } from './models/assetV1.ts';
import type { system } from './system.ts';

export const librarySession = makeAggregateSessionDefinition<typeof system>()({
  identity: memberIdentity,
  systemName: 'team-chatroom',
  aggregateName: 'user',
  aggregateVersion: 1,
  actorName: 'owner',
  actorVersion: 1,
  sessionName: 'library',
  models: { asset: assetV1 },
  contracts: {},
});
