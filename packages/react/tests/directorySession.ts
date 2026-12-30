import { makeServiceSessionDefinition } from '@zerospin/core/serviceSession/make/makeServiceSessionDefinition';

import { authorIdentity } from '../../core/tests/fixtures/recovery/authorIdentity.ts';

import { memberV1 } from './memberV1.ts';

export const directorySession = makeServiceSessionDefinition({
  systemName: 'mail',
  identity: authorIdentity,
  actorName: 'author',
  actorVersion: 1,
  serviceName: 'directory',
  serviceVersion: 1,
  sessionName: 'directory',
  models: {},
  aggregateModels: { member: memberV1 },
});
