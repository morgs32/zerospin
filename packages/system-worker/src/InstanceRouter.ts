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
import type { IEvaluatedAggregateCommand } from './AggregateVersionChain/evaluatedAggregateCommand.js';
import { getAggregateVersionRepo } from './AggregateVersionRepo/getAggregateVersionRepo.js';
import { readGrantedNamedAggregateApi } from './AggregateVersionRepo/readAggregateApi.js';
import type { IFanoutDelivery } from './makeFanoutQueue/makeFanoutQueue.js';
import { getEmittingSystemSpec } from './ownerOperations/getEmittingSystemSpec.js';
import {
  getAggregateAgentVersionRepo,
  getServiceAgentVersionRepo,
} from './ownerOperations/releaseRepoNamespaces.js';
import type { IEvaluatedServiceCommand } from './ServiceVersionChain/evaluatedServiceCommand.js';
import { getServiceVersionRepo } from './ServiceVersionRepo/getServiceVersionRepo.js';
import { getInstanceSystemId } from './workerConfiguration/getInstanceSystemId.js';

async function declaration(release: IOwnerRelease) {
  const spec = await Effect.runPromise(getEmittingSystemSpec(release));
  return getDeclaredOwnerRelease(spec, release);
}

export async function readGrantedAggregateApi(
  release: IOwnerRelease,
  props: typeof AggregateApiAddress.Type,
  method: string,
  input: unknown,
) {
  const address = Schema.decodeUnknownSync(AggregateApiAddress)(props, {
    onExcessProperty: 'error',
  });
  const source = Schema.decodeUnknownSync(OwnerReleaseSchema)(release, {
    onExcessProperty: 'error',
  });
  Schema.decodeUnknownSync(Schema.NonEmptyString)(method);
  const { declared } = await declaration(source);
  const methods = declared.aggregateApiGrants
    ?.filter(
      grant =>
        grant.aggregateName === address.aggregateName &&
        grant.aggregateVersion === address.aggregateVersion,
    )
    .flatMap(grant => grant.methods);
  if (!methods?.includes(method)) {
    throw new Error('Aggregate API read not granted to this owner release');
  }
  const repo = await Effect.runPromise(
    getAggregateVersionRepo({
      key: { systemId: getInstanceSystemId(), ...address },
    }),
  );
  const { result } = await repo.readReleaseApi(method, input);
  return { result };
}

export async function readGrantedServiceApi(
  release: IOwnerRelease,
  contractName: string,
  alias: string,
  method: string,
  input: unknown,
) {
  const source = Schema.decodeUnknownSync(OwnerReleaseSchema)(release, {
    onExcessProperty: 'error',
  });
  Schema.decodeUnknownSync(
    Schema.Tuple([
      Schema.NonEmptyString,
      Schema.NonEmptyString,
      Schema.NonEmptyString,
    ]),
  )([contractName, alias, method]);
  const { owner, declared } = await declaration(source);
  const contractVersion = declared.external[contractName];
  const dependency =
    contractVersion === undefined
      ? undefined
      : owner?.contractVersions[contractName]?.[contractVersion]?.external
          ?.serviceApis?.[alias];
  if (!dependency?.methods.includes(method)) {
    throw new Error('Service API read not granted to this external contract');
  }
  const { serviceName, serviceVersion } = dependency;
  const repo = await Effect.runPromise(
    getServiceVersionRepo({
      key: { systemId: getInstanceSystemId(), serviceName, serviceVersion },
    }),
  );
  const { result } = await repo.readReleaseApi(method, input);
  return { result };
}

const AggregateProjection = Schema.Struct({
  ...AgentSubscription.fields,
  aggregateId: Schema.NonEmptyString,
});

/** Private owner-release binding for Instance-scoped reads and projection delivery. */
export class InstanceRouter extends WorkerEntrypoint<
  Cloudflare.Env,
  IOwnerRelease
> {
  readNamedAggregateApi(
    address: typeof NamedAggregateApiAddress.Type,
    method: string,
    input: unknown,
  ) {
    return readGrantedNamedAggregateApi(this.ctx.props, address, method, input);
  }

  readAggregateApi(
    props: typeof AggregateApiAddress.Type,
    method: string,
    input: unknown,
  ) {
    return readGrantedAggregateApi(this.ctx.props, props, method, input);
  }

  readExternalServiceApi(
    contractName: string,
    alias: string,
    method: string,
    input: unknown,
  ) {
    return readGrantedServiceApi(
      this.ctx.props,
      contractName,
      alias,
      method,
      input,
    );
  }

  async deliverAggregateAgentProjection(
    props: typeof AggregateProjection.Type,
    page: IFanoutDelivery<IEvaluatedAggregateCommand>,
  ) {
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
    using reply = await repo.receiveAgentProjection(source, page);
    return { result: reply.result, telemetry: reply.telemetry };
  }

  async deliverServiceAgentProjection(
    props: typeof AgentSubscription.Type,
    page: IFanoutDelivery<IEvaluatedServiceCommand>,
  ) {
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
    using reply = await repo.receiveAgentProjection(source, page);
    return { result: reply.result, telemetry: reply.telemetry };
  }
}
