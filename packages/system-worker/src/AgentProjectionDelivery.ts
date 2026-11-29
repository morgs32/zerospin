import type { IOwnerRelease } from '@zerospin/core/system/ownerReleaseDeployment';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { WorkerEntrypoint } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { AggregateAgentProjectionKeySchema } from './AggregateAgentVersionRepo/aggregateAgentVersionRepoName.js';
import {
  EvaluatedAggregateCommandSchema,
  type IEvaluatedAggregateCommand,
} from './AggregateVersionChain/evaluatedAggregateCommand.js';
import type { IFanoutDelivery } from './makeFanoutQueue/makeFanoutQueue.js';
import {
  getAggregateAgentVersionRepo,
  getServiceAgentVersionRepo,
} from './ownerOperations/releaseRepoNamespaces.js';
import { ServiceAgentProjectionKeySchema } from './ServiceAgentVersionRepo/serviceAgentVersionRepoName.js';
import {
  EvaluatedServiceCommandSchema,
  type IEvaluatedServiceCommand,
} from './ServiceVersionChain/evaluatedServiceCommand.js';

const decodeAggregateDelivery = Schema.decodeUnknownSync(
  Schema.Struct({
    key: AggregateAgentProjectionKeySchema,
    page: Schema.Struct({
      rows: Schema.Array(Schema.toType(EvaluatedAggregateCommandSchema)),
      lastIndex: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    }),
  }),
);

const decodeServiceDelivery = Schema.decodeUnknownSync(
  Schema.Struct({
    key: ServiceAgentProjectionKeySchema,
    page: Schema.Struct({
      rows: Schema.Array(Schema.toType(EvaluatedServiceCommandSchema)),
      lastIndex: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    }),
  }),
);

type IAggregateSubscriber = Parameters<
  typeof getAggregateAgentVersionRepo
>[0]['key'];
type IServiceSubscriber = Parameters<
  typeof getServiceAgentVersionRepo
>[0]['key'];

declare global {
  namespace Cloudflare {
    interface Env {
      ZEROSPIN_AGENT_PROJECTION_DELIVERY?: Pick<
        AgentProjectionDelivery,
        'receiveAggregate' | 'receiveService'
      >;
    }
  }
}

/** The owner release service binding supplies the sending identity independently of the page. */
export class AgentProjectionDelivery extends WorkerEntrypoint<
  Cloudflare.Env,
  { systemId: string } & IOwnerRelease
> {
  async #currentSpec(systemId: string) {
    if (
      systemId !== this.ctx.props.systemId ||
      systemId !== this.env.ZEROSPIN_SYSTEM_ID
    ) {
      throw new Error(
        'Projection delivery System ID differs from the bound Instance',
      );
    }
    const reply =
      await this.env.SYSTEM_REPO.getByName(systemId).getAcceptedSystemSpec();
    const spec = await Effect.runPromise(readRpcEnvelope(reply));
    if (spec === null) {
      throw new Error('Current accepted SystemSpec unavailable');
    }
    return spec;
  }

  async receiveAggregate(
    subscriber: IAggregateSubscriber,
    delivery: IFanoutDelivery<IEvaluatedAggregateCommand>,
  ) {
    const { key, page } = decodeAggregateDelivery(
      { key: subscriber, page: delivery },
      { onExcessProperty: 'error' },
    );
    const sender = this.ctx.props;
    if (
      !('aggregateName' in sender) ||
      key.aggregateName !== sender.aggregateName ||
      key.aggregateVersion !== sender.aggregateVersion
    ) {
      throw new Error(
        'Aggregate projection delivery differs from the bound release',
      );
    }
    const spec = await this.#currentSpec(key.systemId);
    const declaration =
      spec.aggregates[key.aggregateName]?.agentVersions[key.agentName]?.[
        key.agentVersion
      ];
    if (!declaration) return 'withdrawn' as const;
    if (declaration.ownerReleaseVersion !== key.aggregateVersion) {
      throw new Error('Aggregate projection owner release mismatch');
    }
    const repo = await Effect.runPromise(getAggregateAgentVersionRepo({ key }));
    using receiver = await repo.agentVersionChainFanoutSubscriber({
      systemId: key.systemId,
      aggregateName: key.aggregateName,
      aggregateVersion: key.aggregateVersion,
      aggregateId: key.aggregateId,
    });
    await Effect.runPromise(readRpcEnvelope(await receiver.receive(page)));
    return 'delivered' as const;
  }

  async receiveService(
    subscriber: IServiceSubscriber,
    delivery: IFanoutDelivery<IEvaluatedServiceCommand>,
  ) {
    const { key, page } = decodeServiceDelivery(
      { key: subscriber, page: delivery },
      { onExcessProperty: 'error' },
    );
    const sender = this.ctx.props;
    if (
      !('serviceName' in sender) ||
      key.serviceName !== sender.serviceName ||
      key.serviceVersion !== sender.serviceVersion
    ) {
      throw new Error(
        'Service projection delivery differs from the bound release',
      );
    }
    const spec = await this.#currentSpec(key.systemId);
    const declaration =
      spec.services[key.serviceName]?.agentVersions[key.agentName]?.[
        key.agentVersion
      ];
    if (!declaration) return 'withdrawn' as const;
    if (declaration.ownerReleaseVersion !== key.serviceVersion) {
      throw new Error('Service projection owner release mismatch');
    }
    const repo = await Effect.runPromise(getServiceAgentVersionRepo({ key }));
    using receiver = await repo.agentVersionRepoFanoutSubscriber({
      systemId: key.systemId,
      serviceName: key.serviceName,
      serviceVersion: key.serviceVersion,
    });
    await Effect.runPromise(readRpcEnvelope(await receiver.receive(page)));
    return 'delivered' as const;
  }
}
