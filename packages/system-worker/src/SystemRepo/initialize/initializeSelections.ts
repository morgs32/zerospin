import type { IAggregateSpec } from '@zerospin/core/aggregate/AggregateSpecSchema';
import {
  selectionStreamKey,
  type ISelectionBinding,
} from '@zerospin/core/models/selectionBinding';
import type { IServiceSpec } from '@zerospin/core/service/ServiceSpecSchema';
import {
  getAggregateSelectionConsumers,
  getServiceSelectionBindings,
} from '@zerospin/core/system/selectionSubscriptions';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeZerospinError, type IZerospinErrorJson } from '@zerospin/error';
import type { IRpcEnvelope } from '@zerospin/logger';
import { env } from 'cloudflare:workers';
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
  const catalog = env.SYSTEM_REPO.getByName('system');
  yield* Effect.promise(() =>
    catalog.authorizeAggregateSelectionEnrollment(binding),
  ).pipe(Effect.flatMap(readRpcEnvelope));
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
  const catalog = env.SYSTEM_REPO.getByName('system');
  yield* Effect.promise(() =>
    catalog.authorizeServiceSelectionEnrollment(binding),
  ).pipe(Effect.flatMap(readRpcEnvelope));
  return yield* subscribe(source, {
    subscriber,
    binding,
    ...(initializationId !== undefined && { initializationId }),
  });
});

// Readiness is per exact evaluator, even when the publisher has one
// enrollment for the destination Chain across a gap in declarations.
function consumingVersions(
  releases: Readonly<Record<string, IAggregateSpec | IServiceSpec>>,
  subscriberVersion: number,
  namespace: string,
) {
  const declaration = releases[subscriberVersion]?.subscriptions?.[namespace];
  if (!declaration) return [];
  return Object.values(releases)
    .filter(release => isEqual(release.subscriptions?.[namespace], declaration))
    .map(release => release.version);
}

const initializeAggregateSelection = Effect.fn(
  'SystemRepo.initializeAggregateSelection',
)(function* (props: {
  system: ISystemSpec;
  binding: ISelectionBinding;
  initializationId: string;
  isServiceEligible: (serviceName: string, serviceVersion: number) => boolean;
}) {
  const { system, binding, initializationId, isServiceEligible } = props;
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
    if (!isServiceEligible(binding.serviceName, serviceVersion)) continue;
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
  aggregateVersion: number;
  initializationId: string;
}) {
  const { binding, aggregateVersion, initializationId } = props;
  const { catchup } = yield* subscribeServiceSelection(
    binding,
    initializationId,
  );
  const through = yield* catchup;
  yield* verifyServiceSelection({ binding, through, aggregateVersion });
});

/** A new Aggregate can first be opened through a successor. Enroll with the
 * catalog's shared binding, but verify the exact addressed release. */
export function initializeAggregateSubscriptions(
  system: ISystemSpec,
  key: IInstance,
  initializationId: string,
  isEligible: (aggregateVersion: number) => boolean,
) {
  if (!isEligible(key.aggregateVersion)) {
    return Effect.fail(makeZerospinError('owner-release-not-ready'));
  }
  const releases = system.aggregates[key.aggregateName]!.releases;
  const subscriptions = getServiceSelectionBindings(system, key).map(
    binding => {
      const versions = consumingVersions(
        releases,
        key.aggregateVersion,
        binding.namespace,
      );
      const aggregateVersion = versions
        .toSorted((a, b) => a - b)
        .find(isEligible);
      return aggregateVersion === undefined
        ? binding
        : { ...binding, aggregateVersion };
    },
  );
  return Effect.forEach(
    subscriptions,
    binding =>
      initializeServiceSelection({
        binding,
        aggregateVersion: key.aggregateVersion,
        initializationId,
      }),
    { concurrency: 8, discard: true },
  );
}

export function initializeInstanceSelections(props: {
  system: ISystemSpec;
  key: IInstance;
  initializationId: string;
  isAggregateEligible: (aggregateVersion: number) => boolean;
  isServiceEligible: (serviceName: string, serviceVersion: number) => boolean;
}) {
  const {
    system,
    key,
    initializationId,
    isAggregateEligible,
    isServiceEligible,
  } = props;
  const aggregateSelections = new Map<string, ISelectionBinding>();
  const consumers = getAggregateSelectionConsumers(system, key).toSorted(
    (left, right) => left.serviceVersion - right.serviceVersion,
  );
  for (const route of consumers) {
    if (!isServiceEligible(route.serviceName, route.serviceVersion)) continue;
    const binding = {
      ...route,
      systemId: key.systemId,
      aggregateId: key.aggregateId,
    };
    const stream = selectionStreamKey(binding, binding.aggregateVersion);
    if (!aggregateSelections.has(stream))
      aggregateSelections.set(stream, binding);
  }
  return Effect.all(
    [
      Effect.forEach(
        aggregateSelections.values(),
        binding =>
          initializeAggregateSelection({
            system,
            binding,
            initializationId,
            isServiceEligible,
          }),
        { concurrency: 8, discard: true },
      ),
      initializeAggregateSubscriptions(
        system,
        key,
        initializationId,
        isAggregateEligible,
      ),
    ],
    { concurrency: 2, discard: true },
  );
}
