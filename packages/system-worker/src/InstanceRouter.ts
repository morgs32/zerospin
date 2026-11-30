import type { IOwnerRelease } from '@zerospin/core/system/ownerReleaseDeployment';
import { WorkerEntrypoint } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { AgentSubscription } from './agentSubscriptions/agentSubscriptions.js';
import {
  getAggregateAgentVersionRepo,
  getServiceAgentVersionRepo,
} from './ownerOperations/releaseRepoNamespaces.js';
import { getInstanceSystemId } from './workerConfiguration/getInstanceSystemId.js';

const AggregateProjection = Schema.Struct({
  ...AgentSubscription.fields,
  aggregateId: Schema.NonEmptyString,
});

/** Private owner-release binding. Only the Agent identity and Aggregate instance vary per call. */
export class InstanceRouter extends WorkerEntrypoint<
  Cloudflare.Env,
  IOwnerRelease
> {
  async openAggregateAgentProjection(props: typeof AggregateProjection.Type) {
    const release = this.ctx.props;
    if (!('aggregateName' in release)) {
      throw new Error('Expected a bound Aggregate release');
    }
    const { aggregateId, agentName, agentVersion } = Schema.decodeUnknownSync(
      AggregateProjection,
    )(props, { onExcessProperty: 'error' });
    const source = { systemId: getInstanceSystemId(), ...release, aggregateId };
    const repo = await Effect.runPromise(
      getAggregateAgentVersionRepo({
        key: { ...source, agentName, agentVersion },
      }),
    );
    return await repo.agentVersionChainFanoutSubscriber(source);
  }

  async openServiceAgentProjection(props: typeof AgentSubscription.Type) {
    const release = this.ctx.props;
    if (!('serviceName' in release)) {
      throw new Error('Expected a bound Service release');
    }
    const agent = Schema.decodeUnknownSync(AgentSubscription)(props, {
      onExcessProperty: 'error',
    });
    const source = { systemId: getInstanceSystemId(), ...release };
    const repo = await Effect.runPromise(
      getServiceAgentVersionRepo({
        key: { ...source, ...agent },
      }),
    );
    return await repo.agentVersionRepoFanoutSubscriber(source);
  }
}
