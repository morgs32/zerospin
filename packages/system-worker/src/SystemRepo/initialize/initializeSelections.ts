import type { IAggregateSpec } from '@zerospin/core/aggregate/AggregateSpecSchema';
import {
  selectionStreamKey,
  type ISelectionBinding,
} from '@zerospin/core/models/selectionBinding';
import type { IServiceSpec } from '@zerospin/core/service/ServiceSpecSchema';
import type { IOwnerRelease } from '@zerospin/core/system/ownerReleaseDeployment';
import {
  getAggregateSelectionConsumers,
  getServiceSelectionBindings,
} from '@zerospin/core/system/selectionSubscriptions';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import {
  isZerospinError,
  makeZerospinError,
  type IAnyError,
  type IZerospinErrorJson,
} from '@zerospin/error';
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

type IAuthorizeSelectionEnrollment = (
  binding: ISelectionBinding,
  subscriber: IOwnerRelease,
) => Effect.Effect<void, IAnyError>;

interface ISelectionEnrollmentOptions {
  authorize: IAuthorizeSelectionEnrollment;
  initializationId?: string;
}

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
)(function* (
  props: ISelectionEnrollmentOptions & { binding: ISelectionBinding },
) {
  const { binding, authorize, initializationId } = props;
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
  yield* authorize(binding, subscriber);
  return yield* subscribe(source, {
    subscriber,
    binding,
    ...(initializationId !== undefined && { initializationId }),
  });
});

/** The source Service selects profiles for the verified Aggregate ID. */
export const subscribeServiceSelection = Effect.fn(
  'SystemRepo.subscribeServiceSelection',
)(function* (
  props: ISelectionEnrollmentOptions & { binding: ISelectionBinding },
) {
  const { binding, authorize, initializationId } = props;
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
  yield* authorize(binding, subscriber);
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
  authorize: IAuthorizeSelectionEnrollment;
}) {
  const { system, binding, initializationId, isServiceEligible, authorize } =
    props;
  const { catchup } = yield* subscribeAggregateSelection({
    binding,
    initializationId,
    authorize,
  });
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
  authorize: IAuthorizeSelectionEnrollment;
}) {
  const { binding, aggregateVersion, initializationId, authorize } = props;
  const { catchup } = yield* subscribeServiceSelection({
    binding,
    initializationId,
    authorize,
  });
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
  authorize: IAuthorizeSelectionEnrollment,
) {
  if (!isEligible(key.aggregateVersion)) {
    return Effect.fail(makeZerospinError('owner-release-not-ready'));
  }
  const releases = system.aggregates[key.aggregateName]!.releases;
  return Effect.forEach(
    getServiceSelectionBindings(system, key),
    binding =>
      Effect.gen(function* () {
        const versions = consumingVersions(
          releases,
          key.aggregateVersion,
          binding.namespace,
        ).toSorted((a, b) => a - b);
        for (const aggregateVersion of versions) {
          if (!isEligible(key.aggregateVersion)) {
            return yield* makeZerospinError('owner-release-retired');
          }
          if (!isEligible(aggregateVersion)) continue;
          const verified = yield* initializeServiceSelection({
            binding: { ...binding, aggregateVersion },
            aggregateVersion: key.aggregateVersion,
            initializationId,
            authorize,
          }).pipe(
            Effect.as(true),
            Effect.catchIf(
              error =>
                isZerospinError(error) &&
                error.code === 'owner-release-retired' &&
                !isEligible(aggregateVersion),
              () => Effect.succeed(false),
            ),
          );
          if (verified) return;
        }
        return yield* makeZerospinError('owner-release-retired');
      }),
    { concurrency: 8, discard: true },
  );
}

export function initializeInstanceSelections(props: {
  system: ISystemSpec;
  key: IInstance;
  initializationId: string;
  isAggregateEligible: (aggregateVersion: number) => boolean;
  authorize: IAuthorizeSelectionEnrollment;
  isServiceEligible: (serviceName: string, serviceVersion: number) => boolean;
}) {
  const {
    system,
    key,
    initializationId,
    isAggregateEligible,
    isServiceEligible,
    authorize,
  } = props;
  const aggregateSelections = new Map<string, ISelectionBinding[]>();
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
    const candidates = aggregateSelections.get(stream);
    if (candidates) candidates.push(binding);
    else aggregateSelections.set(stream, [binding]);
  }
  const aggregates = system.aggregates[key.aggregateName]!.releases;
  const serviceSelections = getServiceSelectionBindings(system, key);
  return Effect.all(
    [
      Effect.forEach(
        aggregateSelections.values(),
        candidates =>
          Effect.gen(function* () {
            for (const binding of candidates) {
              const { serviceName, serviceVersion } = binding;
              if (!isServiceEligible(serviceName, serviceVersion)) continue;
              const verified = yield* initializeAggregateSelection({
                system,
                binding,
                initializationId,
                isServiceEligible,
                authorize,
              }).pipe(
                Effect.as(true),
                Effect.catchIf(
                  error =>
                    isZerospinError(error) &&
                    error.code === 'owner-release-retired' &&
                    !isServiceEligible(serviceName, serviceVersion),
                  () => Effect.succeed(false),
                ),
              );
              if (verified) return;
            }
          }),
        { concurrency: 8, discard: true },
      ),
      Effect.forEach(
        serviceSelections,
        binding =>
          Effect.gen(function* () {
            const versions = consumingVersions(
              aggregates,
              key.aggregateVersion,
              binding.namespace,
            ).toSorted((a, b) => a - b);
            if (versions.find(isAggregateEligible) !== key.aggregateVersion) {
              return;
            }
            const { catchup } = yield* subscribeServiceSelection({
              binding,
              initializationId,
              authorize,
            });
            const through = yield* catchup;
            // Take one publisher obligation for this startup while requiring
            // separate evaluations on every still-eligible subscribed release.
            for (const aggregateVersion of versions) {
              if (isAggregateEligible(aggregateVersion)) {
                yield* verifyServiceSelection({
                  binding,
                  through,
                  aggregateVersion,
                });
              }
            }
          }),
        { concurrency: 8, discard: true },
      ),
    ],
    { concurrency: 2, discard: true },
  );
}
