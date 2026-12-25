import { makeAggregateSessionDefinition } from '@zerospin/browser';
import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import type { ISystem } from '@zerospin/core/system/types';
import { primitives } from '@zerospin/shapes';
import * as Schema from 'effect/Schema';

import { addListItem } from './addListItemV1';
import { listItemV1 } from './listItemV1';

export const listSession = makeAggregateSessionDefinition<ISystem>()({
  identity: makeIdentity({ userId: primitives.text() }),
  systemName: 'standalone',
  aggregateName: 'list',
  aggregateVersion: 1,
  actorName: 'storybook',
  actorVersion: 1,
  sessionName: 'listSession',
  claimsSchema: Schema.Struct({ aggregateId: Schema.String }),
  models: { listItem: listItemV1 },
  contracts: { addListItem },
});
