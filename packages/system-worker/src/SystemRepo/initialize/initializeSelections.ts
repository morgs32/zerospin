import type { IAggregateSpec } from '@zerospin/core/aggregate/AggregateSpecSchema';
import type { ISelectionBinding } from '@zerospin/core/models/selectionBinding';
import type { IServiceSpec } from '@zerospin/core/service/ServiceSpecSchema';
import {
  getAggregateSelectionSubscriptions,
  getServiceSelectionSubscriptions,
} from '@zerospin/core/system/selectionSubscriptions';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import type { IZerospinErrorJson } from '@zerospin/error';
import type { IRpcEnvelope } from '@zerospin/logger';
import * as Effect from 'effect/Effect';
import { isEqual } from 'es-toolkit';

import { getAggregateVersionRepo } from '../../AggregateVersionRepo/getAggregateVersionRepo.js';
import type {
  IAggregateSelectionSubscription,
  IServiceSelectionSubscription,
} from '../../makeSelectionFanoutQueue/selectionEnrollment.js';
import { getServiceVersionRepo } from '../../ServiceVersionRepo/getServiceVersionRepo.js';
import { makeCallerLifetime } from '../../SystemApi/makeCallerLifetime.js';

import {
  verifyAggregateSelection,
  verifyServiceSelection,
} from './verifySelectionOutcomes.js';

type IInstance = Pick<
  ISelectionBinding,
  'systemId' | 'aggregateName' | 'aggregateVersion' | 'aggregateId'
>;
type ISubscription =
  | IAggregateSelectionSubscription
  | IServiceSelectionSubscription;

/** Enrollment returns once recovery is armed. Cancellation after that releases
 * only the wait, even across the owner Worker boundary. */
function subscribe<SUBSCRIPTION extends ISubscription>(
  source: {
    subscribeSelection(
      subscription: SUBSCRIPTION,
    ): Promise<IRpcEnvelope<void, IZerospinErrorJson>>;
    catchupSelection(
      subscription: SUBSCRIPTION,
      callerLifetime: ReadableStream<Uint8Array>,
    ): Promise<IRpcEnvelope<number, IZerospinErrorJson>>;
  },
  subscription: SUBSCRIPTION,
) {
  const catchup = Effect.promise(async signal => {
    using lifetime = makeCallerLifetime(signal);
    return await source.catchupSelection(subscription, lifetime.stream);
  }).pipe(Effect.flatMap(readRpcEnvelope));
  return Effect.promise(() => source.subscribeSelection(subscription)).pipe(
    Effect.flatMap(readRpcEnvelope),
    Effect.as({ catchup }),
  );
}

/** The Service consumes a single Aggregate instance’s selection. */
export const subscribeAggregateSelection = Effect.fn(
  'SystemRepo.subscribeAggregateSelection',
)(function* (binding: ISelectionBinding, initializationId?: string) {
  const {
    systemId,
    aggregateName,
    aggregateId,
    aggregateVersion,
    serviceName,
    serviceVersion,
  } = binding;
  const source = yield* getAggregateVersionRepo({
    key: { systemId, aggregateName, aggregateId, aggregateVersion },
  });
  const subscriber = { systemId, serviceName, serviceVersion };
  return yield* subscribe(source, {
    subscriber,
    binding,
    ...(initializationId !== undefined && { initializationId }),
  });
});

/** The source Service selects profiles for the verified Aggregate ID. */
export const subscribeServiceSelection = Effect.fn(
  'SystemRepo.subscribeServiceSelection',
)(function* (binding: ISelectionBinding, initializationId?: string) {
  const {
    systemId,
    aggregateName,
    aggregateId,
    aggregateVersion,
    serviceName,
    serviceVersion,
  } = binding;
  const source = yield* getServiceVersionRepo({
    key: { systemId, serviceName, serviceVersion },
  });
  const subscriber = { systemId, aggregateName, aggregateId, aggregateVersion };
  return yield* subscribe(source, {
    subscriber,
    binding,
    ...(initializationId !== undefined && { initializationId }),
  });
});

// A branch or rebuild shares its predecessor's assignment until it changes
// the subscription. Each release still owes its own evaluation at that position.
function consumingVersions(
  releases: Readonly<Record<string, IAggregateSpec | IServiceSpec>>,
  subscriberVersion: number,
  namespace: string,
) {
  const declaration = releases[subscriberVersion]?.subscriptions?.[namespace];
  if (!declaration) return [];
  return Object.values(releases).flatMap(release => {
    let current: IAggregateSpec | IServiceSpec | undefined = release;
    while (current && current.version !== subscriberVersion) {
      if (!isEqual(current.subscriptions?.[namespace], declaration)) {
        return [];
      }
      const predecessor: number | undefined =
        current.branchFrom ?? current.rebuildFrom;
      current = predecessor === undefined ? undefined : releases[predecessor];
    }
    return current ? [release.version] : [];
  });
}

const initializeAggregateSelection = Effect.fn(
  'SystemRepo.initializeAggregateSelection',
)(function* (props: {
  system: ISystemSpec;
  binding: ISelectionBinding;
  initializationId: string;
}) {
  const { system, binding, initializationId } = props;
  const { catchup } = yield* subscribeAggregateSelection(
    binding,
    initializationId,
  );
  const through = yield* catchup;
  const services = system.services[binding.serviceName]!.releases;
  for (const serviceVersion of consumingVersions(
    services,
    binding.serviceVersion,
    binding.namespace,
  )) {
    yield* verifyAggregateSelection({
      binding,
      through,
      serviceVersion,
    });
  }
});

const initializeServiceSelection = Effect.fn(
  'SystemRepo.initializeServiceSelection',
)(function* (props: {
  binding: ISelectionBinding;
  versions: readonly number[];
  initializationId: string;
}) {
  const { binding, versions, initializationId } = props;
  const { catchup } = yield* subscribeServiceSelection(
    binding,
    initializationId,
  );
  const through = yield* catchup;
  for (const aggregateVersion of versions) {
    yield* verifyServiceSelection({ binding, through, aggregateVersion });
  }
});

/** A new Aggregate can first be opened through a successor. Resolve its
 * original subscriptions while keeping the readiness grant instance-local. */
export function initializeAggregateSubscriptions(
  system: ISystemSpec,
  key: IInstance,
  initializationId: string,
) {
  const releases = system.aggregates[key.aggregateName]!.releases;
  const subscriptions = Object.values(releases).flatMap(release =>
    getServiceSelectionSubscriptions(system, {
      ...key,
      aggregateVersion: release.version,
    }).filter(binding =>
      consumingVersions(
        releases,
        binding.aggregateVersion,
        binding.namespace,
      ).includes(key.aggregateVersion),
    ),
  );
  return Effect.forEach(
    subscriptions,
    binding =>
      initializeServiceSelection({
        binding,
        versions: [key.aggregateVersion],
        initializationId,
      }),
    { concurrency: 8, discard: true },
  );
}

export function initializeInstanceSelections(
  system: ISystemSpec,
  key: IInstance,
  initializationId: string,
) {
  const aggregateSelections = getAggregateSelectionSubscriptions(system, key);
  const serviceSelections = getServiceSelectionSubscriptions(system, key);
  const aggregates = system.aggregates[key.aggregateName]!.releases;
  return Effect.all(
    [
      Effect.forEach(
        aggregateSelections,
        binding =>
          initializeAggregateSelection({ system, binding, initializationId }),
        {
          concurrency: 8,
          discard: true,
        },
      ),
      Effect.forEach(
        serviceSelections,
        binding =>
          initializeServiceSelection({
            binding,
            initializationId,
            versions: consumingVersions(
              aggregates,
              binding.aggregateVersion,
              binding.namespace,
            ),
          }),
        {
          concurrency: 8,
          discard: true,
        },
      ),
    ],
    { concurrency: 2, discard: true },
  );
}
