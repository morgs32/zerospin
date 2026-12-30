import { makeServiceSessionDefinition } from '@zerospin/core/serviceSession/make/makeServiceSessionDefinition';

import { repositoryV1 } from '../../declarations/models/repositoryV1.ts';
import { authentication } from '../../declarations/repositoryAuthentication.ts';

import { serviceTransferOwnershipV1 } from './serviceTransferOwnershipV1.ts';
import { serviceTransferV1 } from './serviceTransferV1.ts';

export const repositorySession = makeServiceSessionDefinition({
  identity: authentication.identity,
  systemName: 'actor-selections',
  serviceName: 'hosting',
  serviceVersion: 1,
  actorName: 'member',
  actorVersion: 1,
  sessionName: 'repositories',
  models: { repository: repositoryV1 },
  contracts: {
    transfer: serviceTransferV1,
    transferOwnership: serviceTransferOwnershipV1,
  },
});
