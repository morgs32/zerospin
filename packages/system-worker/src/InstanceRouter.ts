import type { IAggregateApiGrant } from '@zerospin/core/system/aggregateApiGrants';
import {
  OwnerReleaseSchema,
  type IOwnerRelease,
} from '@zerospin/core/system/ownerReleaseDeployment';
import { AggregateApiAddress } from '@zerospin/core/systemApi/IReleaseApiGatewayRpc';
import { WorkerEntrypoint } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { AgentSubscription } from './agentSubscriptions/agentSubscriptions.js';
import { getAggregateVersionRepo } from './AggregateVersionRepo/getAggregateVersionRepo.js';
import {
  getAggregateAgentVersionRepo,
  getServiceAgentVersionRepo,
} from './ownerOperations/releaseRepoNamespaces.js';
import { getInstanceSystemId } from './workerConfiguration/getInstanceSystemId.js';

const AggregateProjection = Schema.Struct({
  ...AgentSubscription.fields,
  aggregateId: Schema.NonEmptyString,
});

/** Private owner-release binding for Instance-scoped reads and projection delivery. */
export class InstanceRouter extends WorkerEntrypoint<
  Cloudflare.Env,
  IOwnerRelease & { aggregateApiGrants?: readonly IAggregateApiGrant['to'][] }
> {
  /** Grant one exact Aggregate release’s declared reads to a backend in this Instance. */
  async getAggregateApi(props: typeof AggregateApiAddress.Type) {
    const address = Schema.decodeUnknownSync(AggregateApiAddress)(props, {
      onExcessProperty: 'error',
    });
    const methods = this.ctx.props.aggregateApiGrants
      ?.filter(
        grant =>
          grant.aggregateName === address.aggregateName &&
          grant.aggregateVersion === address.aggregateVersion,
      )
      .flatMap(grant => grant.methods);
    if (!methods?.length) {
      throw new Error('Aggregate API read not granted to this owner release');
    }
    const repo = await Effect.runPromise(
      getAggregateVersionRepo({
        key: { systemId: getInstanceSystemId(), ...address },
      }),
    );
    return await repo.getReleaseApi(methods);
  }

  async openAggregateAgentProjection(props: typeof AggregateProjection.Type) {
    const release = Schema.decodeUnknownSync(OwnerReleaseSchema)(
      this.ctx.props,
    );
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
    const release = Schema.decodeUnknownSync(OwnerReleaseSchema)(
      this.ctx.props,
    );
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
