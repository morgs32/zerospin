import { getDeclaredOwnerRelease } from '@zerospin/core/system/getReleaseDependencies';
import {
  OwnerReleaseSchema,
  type IOwnerRelease,
} from '@zerospin/core/system/ownerReleaseDeployment';
import {
  AggregateApiAddress,
  type NamedAggregateApiAddress,
} from '@zerospin/core/systemApi/IReleaseApiGatewayRpc';
import { WorkerEntrypoint } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { AgentSubscription } from './agentSubscriptions/agentSubscriptions.js';
import { getAggregateAgentRepo } from './AggregateAgentRepo/getAggregateAgentRepo.js';
import { getAggregateVersionRepo } from './AggregateVersionRepo/getAggregateVersionRepo.js';
import { openNamedAggregateApi } from './AggregateVersionRepo/readAggregateApi.js';
import { getEmittingSystemSpec } from './ownerOperations/getEmittingSystemSpec.js';
import { getServiceAgentRepo } from './ServiceAgentRepo/getServiceAgentRepo.js';
import { getServiceVersionRepo } from './ServiceVersionRepo/getServiceVersionRepo.js';
import { getInstanceSystemId } from './workerConfiguration/getInstanceSystemId.js';

const AggregateProjection = Schema.Struct({
  ...AgentSubscription.fields,
  aggregateId: Schema.NonEmptyString,
});

/** Private owner-release binding for Instance-scoped reads and projection delivery. */
export class InstanceRouter extends WorkerEntrypoint<
  Cloudflare.Env,
  IOwnerRelease
> {
  async #getDeclaration() {
    const release = Schema.decodeUnknownSync(OwnerReleaseSchema)(
      this.ctx.props,
    );
    const spec = await Effect.runPromise(getEmittingSystemSpec(release));
    return getDeclaredOwnerRelease(spec, release);
  }

  /** Grant one exact Aggregate release’s declared reads to a backend in this Instance. */
  async getAggregateApi(props: typeof AggregateApiAddress.Type) {
    const address = Schema.decodeUnknownSync(AggregateApiAddress)(props, {
      onExcessProperty: 'error',
    });
    const { declared } = await this.#getDeclaration();
    const methods = declared.aggregateApiGrants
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

  getNamedAggregateApi(address: typeof NamedAggregateApiAddress.Type) {
    const release = Schema.decodeUnknownSync(OwnerReleaseSchema)(
      this.ctx.props,
    );
    return openNamedAggregateApi(release, address);
  }

  async getExternalServiceApi(contractName: string, alias: string) {
    const { owner, declared } = await this.#getDeclaration();
    const contractVersion = declared.external[contractName];
    const dependency =
      contractVersion === undefined
        ? undefined
        : owner?.contractVersions[contractName]?.[contractVersion]?.external
            ?.serviceApis?.[alias];
    if (!dependency) {
      throw new Error('Service API read not granted to this external contract');
    }
    const { serviceName, serviceVersion, methods } = dependency;
    const repo = await Effect.runPromise(
      getServiceVersionRepo({
        key: { systemId: getInstanceSystemId(), serviceName, serviceVersion },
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
      getAggregateAgentRepo({
        key: {
          systemId: source.systemId,
          aggregateName: release.aggregateName,
          aggregateId,
          agentName,
        },
      }),
    );
    return await repo.agentFanoutSubscriber(source, agentVersion);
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
      getServiceAgentRepo({
        key: {
          systemId: source.systemId,
          serviceName: release.serviceName,
          agentName: agent.agentName,
        },
      }),
    );
    return await repo.agentFanoutSubscriber(source, agent.agentVersion);
  }
}
