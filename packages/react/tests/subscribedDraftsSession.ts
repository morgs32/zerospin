import { makeAggregateSessionDefinition } from '@zerospin/core/sessionDefinition/makeAggregateSessionDefinition';
import type { ISystem } from '@zerospin/core/system/types';

import { authorIdentity } from '../../core/tests/fixtures/recovery/authorIdentity.ts';
import { draftV1 } from '../../core/tests/fixtures/recovery/draftV1.ts';
import { folderV1 } from '../../core/tests/fixtures/recovery/folderV1.ts';

export const subscribedDraftsSession =
  makeAggregateSessionDefinition<ISystem>()({
    systemName: 'mail',
    identity: authorIdentity,
    actorName: 'author',
    actorVersion: 1,
    aggregateName: 'mailbox',
    aggregateVersion: 1,
    sessionName: 'subscribedDrafts',
    models: {},
    serviceModels: { draft: draftV1, folder: folderV1 },
    contracts: {},
  });
