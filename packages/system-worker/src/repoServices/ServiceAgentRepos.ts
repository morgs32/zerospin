import * as Context from 'effect/Context';

import type { getServiceAgentRepo } from '../ServiceAgentRepo/getServiceAgentRepo.js';

/** Acquire the durable executor for one registered Service Agent definition. */
export class ServiceAgentRepos extends Context.Service<
  ServiceAgentRepos,
  { getRepo: typeof getServiceAgentRepo }
>()('ServiceAgentRepos') {}
