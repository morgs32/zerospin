import { makeAggregateSessionDefinition } from '@zerospin/core/sessionDefinition/makeAggregateSessionDefinition';
import type { ISystem } from '@zerospin/core/system/types';

import { authorIdentity } from './authorIdentity.ts';
import { authorV1 } from './authorV1.ts';
import { draftV1 } from './draftV1.ts';

export const mailbox = {
  systemName: 'mail',
  aggregateName: 'mailbox',
  aggregateVersion: 1,
  actorName: 'author',
  actorVersion: 1,
  sessionName: 'drafts',
} as const;
export const draftSession = makeAggregateSessionDefinition<ISystem>()({
  ...mailbox,
  identity: authorIdentity,
  models: { draft: draftV1 },
  contracts: authorV1.contracts,
});
