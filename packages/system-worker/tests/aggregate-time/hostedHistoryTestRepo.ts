import { env, withEnv } from 'cloudflare:workers';

import { AggregateVersionChain } from '../../src/AggregateVersionChain/AggregateVersionChain.ts';

// Switch only an already activated fixture's read transport. The real hosted
// installation service and deployment registration are outside this fixture.
export function withFixtureHostedHistoryRoute<T>(read: () => Promise<T>) {
  return withEnv(
    { ...env, ZEROSPIN_HOSTED_REGISTRATION: {} },
    read,
  ) as Promise<T>;
}

export class HostedHistoryTestRepo extends AggregateVersionChain {
  async readHostedHistoryPage(
    page: Parameters<AggregateVersionChain['getEvaluatedCommandPage']>[0],
  ) {
    await this.activate();
    return withFixtureHostedHistoryRoute(() =>
      this.getEvaluatedCommandPage(page),
    );
  }
}
