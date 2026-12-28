import { makeDevelopmentAgentWorker } from '@zerospin/agent-worker/AgentWorker';

import { configureAuthoredWorker } from '../../src/workerConfiguration/workerConfiguration.ts';

import config from './system.ts';

configureAuthoredWorker(config);
export const { AggregateAgentRepo, ServiceAgentRepo } =
  makeDevelopmentAgentWorker(config);
export {
  AggregateVersionRepo,
  ServiceVersionRepo,
} from '@zerospin/owner-release-worker/VersionRepos';
export { AggregateVersionArchive } from '../../src/AggregateVersionArchive/AggregateVersionArchive.ts';
export { AggregateVersionChain } from '../../src/AggregateVersionChain/AggregateVersionChain.ts';
export { AggregateActorVersionRepo } from '../../src/AggregateActorVersionRepo/AggregateActorVersionRepo.ts';
export { ServiceVersionArchive } from '../../src/ServiceVersionArchive/ServiceVersionArchive.ts';
export { ServiceVersionChain } from '../../src/ServiceVersionChain/ServiceVersionChain.ts';
export { ServiceActorVersionRepo } from '../../src/ServiceActorVersionRepo/ServiceActorVersionRepo.ts';
