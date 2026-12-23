import * as Context from 'effect/Context';

import type { getAggregateAgentRepo } from '../AggregateAgentRepo/getAggregateAgentRepo.js';

/** Acquire the durable executor for one registered Aggregate Agent definition. */
export class AggregateAgentRepos extends Context.Service<
  AggregateAgentRepos,
  { getRepo: typeof getAggregateAgentRepo }
>()('AggregateAgentRepos') {}
