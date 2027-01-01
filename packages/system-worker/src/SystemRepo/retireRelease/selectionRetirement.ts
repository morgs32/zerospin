import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import {
  selectionStreamKey,
  type ISelectionBinding,
} from '@zerospin/core/models/selectionBinding';
import {
  ownerReleaseKey,
  type IOwnerRelease,
} from '@zerospin/core/system/ownerReleaseDeployment';
import {
  getAggregateSelectionBindings,
  getAggregateSelectionConsumers,
  getServiceSelectionBindings,
} from '@zerospin/core/system/selectionSubscriptions';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import { isEqual } from 'es-toolkit';

import type { ISelectionStop } from '../../makeSelectionFanoutQueue/selectionStorage.js';
import { getAcceptedSystemSpec } from '../getAcceptedSystemSpec/getAcceptedSystemSpec.js';
import { readAcceptedSystemSpecs } from '../registerSystemSpec/readAcceptedSystemSpecs.js';
import { readCurrentSystemSpecHash } from '../requireAcceptedSystemSpec.js';
import { selectionReadinessKey } from '../selectionReadiness.js';
import type { systemRepoDbConfig } from '../systemRepoDbConfig.js';

import {
  isReleaseClosed,
  pendingReleaseRetirementKey,
  pendingReleaseRetirementPrefix,
} from './retiredRelease.js';

const aggregateSelectionPrefix = 'selection-enrollment/aggregate/';
const serviceSelectionPrefix = 'selection-enrollment/service/';

type IRetirementCatalog = Pick<IDb<typeof systemRepoDbConfig>, 'select'>;

export interface IPendingReleaseRetirement {
  release: IOwnerRelease;
  stops: ISelectionStop[];
}

export function hasPendingReleaseRetirement(kv: SyncKvStorage) {
  return (
    Array.from(kv.list({ prefix: pendingReleaseRetirementPrefix, limit: 1 }))
      .length > 0
  );
}

export function readPendingReleaseRetirements(kv: SyncKvStorage) {
  return Array.from(
    kv.list<IPendingReleaseRetirement>({
      prefix: pendingReleaseRetirementPrefix,
    }),
    ([, retirement]) => retirement,
  );
}

function aggregatePublisher({
  aggregateName,
  aggregateVersion,
}: ISelectionBinding) {
  return { aggregateName, aggregateVersion };
}

function servicePublisher({ serviceName, serviceVersion }: ISelectionBinding) {
  return { serviceName, serviceVersion };
}

const aggregateSelection = {
  prefix: aggregateSelectionPrefix,
  key: (binding: ISelectionBinding) =>
    aggregateSelectionPrefix +
    selectionStreamKey(binding, binding.aggregateVersion),
  publisher: aggregatePublisher,
  evaluator: servicePublisher,
  includesEvaluator: (
    spec: ISystemSpec,
    { serviceName, serviceVersion }: ISelectionBinding,
  ) => spec.services[serviceName]?.releases[serviceVersion] !== undefined,
  bindings: getAggregateSelectionBindings,
  consumers: consumersOfAggregateSelection,
  version: (binding: ISelectionBinding) => binding.serviceVersion,
};

const serviceSelection = {
  prefix: serviceSelectionPrefix,
  key: (binding: ISelectionBinding) =>
    serviceSelectionPrefix +
    selectionStreamKey(binding, binding.serviceVersion),
  publisher: servicePublisher,
  evaluator: aggregatePublisher,
  includesEvaluator: (
    spec: ISystemSpec,
    { aggregateName, aggregateVersion }: ISelectionBinding,
  ) => spec.aggregates[aggregateName]?.releases[aggregateVersion] !== undefined,
  bindings: getServiceSelectionBindings,
  consumers: consumersOfServiceSelection,
  version: (binding: ISelectionBinding) => binding.aggregateVersion,
};

function selectionConsumedBy(release: IOwnerRelease) {
  return 'aggregateName' in release ? serviceSelection : aggregateSelection;
}

export function isSelectionConsumerEligible(
  kv: SyncKvStorage,
  release: IOwnerRelease,
  acceptsPending: boolean,
) {
  return (
    !isReleaseClosed(kv, release) &&
    (acceptsPending || kv.get(selectionReadinessKey(release)) !== 'pending')
  );
}

/**
 * Record the intended stream before authorizing the publisher RPC. A first-use
 * request can have started at the publisher before AggregateChain has registered
 * its instance, so retirement cannot discover its work from instance IDs.
 */
export const authorizeSelectionEnrollment = makeTx(
  'SystemRepo.authorizeSelectionEnrollment',
)(function* (
  db: ITx<typeof systemRepoDbConfig>,
  props: {
    kv: SyncKvStorage;
    binding: ISelectionBinding;
    subscriber: IOwnerRelease;
    isCurrent?: (() => boolean) | undefined;
  },
) {
  const { kv, binding, subscriber, isCurrent } = props;
  if (isCurrent && !isCurrent()) {
    return yield* makeZerospinError('system-spec-not-accepted');
  }
  const selection = selectionConsumedBy(subscriber);
  const publisher = selection.publisher(binding);
  if (isReleaseClosed(kv, subscriber) || isReleaseClosed(kv, publisher)) {
    return yield* makeZerospinError('owner-release-retired');
  }
  const pending = kv.get(selectionReadinessKey(subscriber)) === 'pending';
  // Reselecting a retained catalog does not change its insertion order.
  // Pending startup must use the currently selected declaration. Ready exact
  // subscribers may still enroll through an omitted, retained declaration.
  const spec = yield* getAcceptedSystemSpec({
    db,
    selection: pending ? undefined : subscriber,
  }).pipe(
    mapParseError({
      code: 'system-spec-invalid',
      prefix: 'Retained SystemSpec is invalid',
    }),
  );
  if (!spec || (pending && !selection.includesEvaluator(spec, binding))) {
    return yield* makeZerospinError('owner-release-not-ready');
  }
  const subscriptions = selection.bindings(spec, binding);
  if (!subscriptions.some(candidate => isEqual(candidate, binding))) {
    return yield* makeZerospinError('selection-binding-mismatch');
  }
  const stream = selection.key(binding);
  for (const { release, stops } of readPendingReleaseRetirements(kv)) {
    if (selectionConsumedBy(release) !== selection) continue;
    if (
      stops.some(
        stop => !stop.keepStream && selection.key(stop.binding) === stream,
      )
    ) {
      return yield* makeZerospinError({
        code: 'selection-enrollment-stop-pending',
        extra: { retryable: true },
      });
    }
  }
  kv.put(stream, binding);
});

function consumersOfAggregateSelection(
  spec: ISystemSpec,
  binding: ISelectionBinding,
) {
  return getAggregateSelectionConsumers(spec, binding)
    .filter(route => route.serviceName === binding.serviceName)
    .map(route => ({
      ...route,
      systemId: binding.systemId,
      aggregateId: binding.aggregateId,
    }));
}

function consumersOfServiceSelection(
  spec: ISystemSpec,
  binding: ISelectionBinding,
) {
  return Object.values(
    spec.aggregates[binding.aggregateName]?.releases ?? {},
  ).flatMap(({ version: aggregateVersion }) =>
    getServiceSelectionBindings(spec, { ...binding, aggregateVersion }),
  );
}

/** Resolve the exact next evaluator for recoverable registration work. */
export const readEligibleSelectionBinding = Effect.fn(
  'SystemRepo.readEligibleSelectionBinding',
)(function* (props: {
  db: IRetirementCatalog;
  kv: SyncKvStorage;
  binding: ISelectionBinding;
  subscriber: IOwnerRelease;
}) {
  const { db, kv, binding, subscriber } = props;
  const selection = selectionConsumedBy(subscriber);
  const stream = selection.key(binding);
  const publisher = selection.publisher(binding);
  if (isReleaseClosed(kv, publisher)) return undefined;
  const current = readCurrentSystemSpecHash(db);
  const accepted = yield* getAcceptedSystemSpec({
    db,
    selection: subscriber,
  }).pipe(
    mapParseError({
      code: 'system-spec-invalid',
      prefix: 'Retained SystemSpec is invalid',
    }),
  );
  if (
    accepted &&
    isSelectionConsumerEligible(kv, subscriber, current === accepted.hash) &&
    selection
      .bindings(accepted, binding)
      .some(candidate => isEqual(candidate, binding))
  ) {
    return binding;
  }

  const { retained } = yield* readAcceptedSystemSpecs(db);
  const candidates = new Map<string, ISelectionBinding>();
  for (const spec of retained) {
    for (const candidate of selection.consumers(spec, binding)) {
      if (selection.key(candidate) !== stream) continue;
      const evaluator = selection.evaluator(candidate);
      if (isSelectionConsumerEligible(kv, evaluator, current === spec.hash)) {
        candidates.set(ownerReleaseKey(evaluator), candidate);
      }
    }
  }
  // Preserve an in-flight registration while its exact evaluator is eligible.
  return (
    candidates.get(ownerReleaseKey(subscriber)) ??
    Array.from(candidates.values()).toSorted(
      (left, right) => selection.version(left) - selection.version(right),
    )[0]
  );
});

/** Read sharing and prior stops in the same transaction that closes admission. */
export const readSelectionStops = Effect.fn('SystemRepo.readSelectionStops')(
  function* (props: {
    db: IRetirementCatalog;
    kv: SyncKvStorage;
    release: IOwnerRelease;
  }) {
    const { db, kv, release } = props;
    const selection = selectionConsumedBy(release);
    const { retained } = yield* readAcceptedSystemSpecs(db);
    const current = readCurrentSystemSpecHash(db);
    const retiringKey = ownerReleaseKey(release);
    const pendingLastStops = new Set<string>();
    for (const previous of readPendingReleaseRetirements(kv)) {
      if (selectionConsumedBy(previous.release) !== selection) continue;
      for (const stop of previous.stops) {
        if (!stop.keepStream) pendingLastStops.add(selection.key(stop.binding));
      }
    }
    const stops: ISelectionStop[] = [];
    for (const [key, binding] of kv.list<ISelectionBinding>({
      prefix: selection.prefix,
    })) {
      // A successor cannot obtain an enrollment while the preceding last stop
      // is outstanding, so there is no new start for it to stop.
      if (pendingLastStops.has(key)) continue;
      let retiringBinding: ISelectionBinding | undefined;
      let keepStream = false;
      for (const spec of retained) {
        for (const candidate of selection.consumers(spec, binding)) {
          if (selection.key(candidate) !== key) continue;
          const evaluator = selection.evaluator(candidate);
          if (ownerReleaseKey(evaluator) === retiringKey) {
            retiringBinding = candidate;
          } else if (
            isSelectionConsumerEligible(kv, evaluator, spec.hash === current)
          ) {
            keepStream = true;
          }
        }
      }
      if (retiringBinding) stops.push({ binding: retiringBinding, keepStream });
    }
    return stops;
  },
);

export function canDispatchSelectionStop(
  kv: SyncKvStorage,
  release: IOwnerRelease,
  stop: ISelectionStop,
) {
  const selection = selectionConsumedBy(release);
  const stream = selection.key(stop.binding);
  const pending = kv.get<IPendingReleaseRetirement>(
    pendingReleaseRetirementKey(release),
  );
  if (!pending?.stops.some(candidate => isEqual(candidate, stop))) {
    return false;
  }
  if (stop.keepStream) return true;
  // Earlier sharing decisions can still be in flight. Their tombstones
  // must commit before this stop can release the stream to another interval.
  return !readPendingReleaseRetirements(kv).some(
    previous =>
      selectionConsumedBy(previous.release) === selection &&
      previous.stops.some(
        candidate =>
          candidate.keepStream && selection.key(candidate.binding) === stream,
      ),
  );
}

export function acknowledgeSelectionStop(
  kv: SyncKvStorage,
  release: IOwnerRelease,
  stop: ISelectionStop,
) {
  const retirementKey = pendingReleaseRetirementKey(release);
  const retirement = kv.get<IPendingReleaseRetirement>(retirementKey);
  const selection = selectionConsumedBy(release);
  const stream = selection.key(stop.binding);
  const stops = retirement?.stops.filter(
    candidate => !isEqual(candidate, stop),
  );
  if (!retirement || !stops || stops.length === retirement.stops.length) return;

  // The same transaction clears the prior interval's enrollment intent and
  // releases the fence for a successor to record its own enrollment.
  if (!stop.keepStream) kv.delete(stream);
  kv.put(retirementKey, { release, stops });
}
