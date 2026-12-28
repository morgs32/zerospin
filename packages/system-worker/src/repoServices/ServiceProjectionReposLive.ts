import * as Layer from 'effect/Layer';

import { getServiceVersionChain } from '../ownerOperations/releaseRepoNamespaces.js';

import { ServiceVersionChains } from './ServiceVersionChains.js';

export const ServiceProjectionReposLive = Layer.succeed(ServiceVersionChains, {
  getRepo: getServiceVersionChain,
});
