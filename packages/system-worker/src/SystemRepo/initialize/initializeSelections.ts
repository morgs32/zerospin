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

/** The Service consumes a single Aggregate instance's publication. */
export const subscribeAggregateSelection = Effect.fn(
  'SystemRepo.subscribeAggregateSelection',
)(function* (binding: ISelectionBinding) {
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
  return yield* subscribe(source, { subscriber, binding });
});

/** The source Service selects profiles for the verified Aggregate ID. */
export const subscribeServiceSelection = Effect.fn(
  'SystemRepo.subscribeServiceSelection',
)(function* (binding: ISelectionBinding) {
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
  return yield* subscribe(source, { subscriber, binding });
});

// A branch or rebuild shares its predecessor's assignment until it changes
// the import. Each release still owes its own evaluation at that position.
function consumingVersions(
  releases: Readonly<Record<string, IAggregateSpec | IServiceSpec>>,
  subscriberVersion: number,
  namespace: string,
) {
  const subscriber = releases[subscriberVersion];
  const declaration = Object.values(subscriber?.imports ?? {}).find(
    item => item.namespace === namespace,
  );
  if (!declaration) return [];
  return Object.values(releases).flatMap(release => {
    let current: IAggregateSpec | IServiceSpec | undefined = release;
    while (current && current.version !== subscriberVersion) {
      if (
        !Object.values(current.imports ?? {}).some(source =>
          isEqual(source, declaration),
        )
      ) {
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
)(function* (props: { system: ISystemSpec; binding: ISelectionBinding }) {
  const { system, binding } = props;
  const { catchup } = yield* subscribeAggregateSelection(binding);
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
}) {
  const { binding, versions } = props;
  const { catchup } = yield* subscribeServiceSelection(binding);
  const through = yield* catchup;
  for (const aggregateVersion of versions) {
    yield* verifyServiceSelection({ binding, through, aggregateVersion });
  }
});

/** A new Aggregate can first be opened through a successor. Resolve its
 * original subscriptions while keeping the readiness grant instance-local. */
export function initializeAggregateImports(
  system: ISystemSpec,
  key: IInstance,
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
      initializeServiceSelection({ binding, versions: [key.aggregateVersion] }),
    { concurrency: 8, discard: true },
  );
}

export function initializeInstanceSelections(
  system: ISystemSpec,
  key: IInstance,
) {
  const publications = getAggregateSelectionSubscriptions(system, key);
  const imports = getServiceSelectionSubscriptions(system, key);
  const aggregates = system.aggregates[key.aggregateName]!.releases;
  return Effect.all(
    [
      Effect.forEach(
        publications,
        binding => initializeAggregateSelection({ system, binding }),
        {
          concurrency: 8,
          discard: true,
        },
      ),
      Effect.forEach(
        imports,
        binding =>
          initializeServiceSelection({
            binding,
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
