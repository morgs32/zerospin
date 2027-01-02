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

import { getAcceptedSystemSpec } from '../getAcceptedSystemSpec/getAcceptedSystemSpec.js';
import { readAcceptedSystemSpecs } from '../registerSystemSpec/readAcceptedSystemSpecs.js';
import { readCurrentSystemSpecHash } from '../requireAcceptedSystemSpec.js';
import {
  isHistoryOnlyBeforeActivation,
  selectionReadinessKey,
} from '../selectionReadiness.js';
import type { systemRepoDbConfig } from '../systemRepoDbConfig.js';

import {
  isReleaseClosed,
  isReleaseDraining,
  readPendingReleaseRetirement,
  readPendingReleaseRetirements,
  writePendingReleaseRetirement,
  type IRetirementSelectionStop,
} from './retiredRelease.js';

const aggregateSelectionPrefix = 'selection-enrollment/aggregate/';
const serviceSelectionPrefix = 'selection-enrollment/service/';

type IRetirementCatalog = Pick<IDb<typeof systemRepoDbConfig>, 'select'>;

export { hasPendingReleaseRetirement } from './retiredRelease.js';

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
    !isHistoryOnlyBeforeActivation(kv, release) &&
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
  if (
    isHistoryOnlyBeforeActivation(kv, subscriber) ||
    isHistoryOnlyBeforeActivation(kv, publisher)
  ) {
    return yield* makeZerospinError('owner-release-not-ready');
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
  if (
    pendingSelectionStops(kv).some(duty =>
      isLastStopForStream(duty, selection, stream),
    )
  ) {
    return yield* makeZerospinError({
      code: 'selection-enrollment-stop-pending',
      extra: { retryable: true },
    });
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
  if (
    isReleaseClosed(kv, publisher) ||
    isHistoryOnlyBeforeActivation(kv, publisher)
  ) {
    return undefined;
  }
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

function pendingSelectionStops(kv: SyncKvStorage) {
  return readPendingReleaseRetirements(kv).flatMap(retirement =>
    retirement.phase === 'selections' ? retirement.stops : [],
  );
}

function isLastStopForStream(
  { release, stop }: IRetirementSelectionStop,
  selection: ReturnType<typeof selectionConsumedBy>,
  stream: string,
) {
  return (
    !stop.keepStream &&
    selectionConsumedBy(release) === selection &&
    selection.key(stop.binding) === stream
  );
}

/** Freeze the group’s stream decisions after every workflow has settled. */
export const readSelectionStops = Effect.fn('SystemRepo.readSelectionStops')(
  function* (props: {
    db: IRetirementCatalog;
    kv: SyncKvStorage;
    releases: readonly IOwnerRelease[];
  }) {
    const { db, kv, releases } = props;
    const { retained } = yield* readAcceptedSystemSpecs(db);
    const current = readCurrentSystemSpecHash(db);
    const retiring = new Set(releases.map(ownerReleaseKey));
    const previousStops = pendingSelectionStops(kv);
    const stops: IRetirementSelectionStop[] = [];
    for (const selection of [aggregateSelection, serviceSelection]) {
      for (const [key, binding] of kv.list<ISelectionBinding>({
        prefix: selection.prefix,
      })) {
        // A successor cannot enroll while the preceding interval is ending.
        if (
          previousStops.some(duty => isLastStopForStream(duty, selection, key))
        ) {
          continue;
        }
        const retiringBindings = new Map<string, ISelectionBinding>();
        let shared = false;
        for (const spec of retained) {
          for (const candidate of selection.consumers(spec, binding)) {
            if (selection.key(candidate) !== key) continue;
            const release = selection.evaluator(candidate);
            const releaseKey = ownerReleaseKey(release);
            if (retiring.has(releaseKey)) {
              retiringBindings.set(releaseKey, candidate);
            } else if (
              isReleaseDraining(kv, release) ||
              isSelectionConsumerEligible(kv, release, spec.hash === current)
            ) {
              // A different group still needs this stream while its admitted
              // workflows drain, even though it cannot start fresh enrollments.
              shared = true;
            }
          }
        }
        const ordered = Array.from(retiringBindings.keys()).toSorted();
        for (const releaseKey of ordered) {
          const binding = retiringBindings.get(releaseKey)!;
          stops.push({
            release: selection.evaluator(binding),
            stop: {
              binding,
              keepStream: shared || releaseKey !== ordered.at(-1),
            },
          });
        }
      }
    }
    return stops;
  },
);

export function canDispatchSelectionStop(
  kv: SyncKvStorage,
  id: string,
  duty: IRetirementSelectionStop,
) {
  const { release, stop } = duty;
  const selection = selectionConsumedBy(release);
  const stream = selection.key(stop.binding);
  const pending = readPendingReleaseRetirement(kv, id);
  if (
    pending?.phase !== 'selections' ||
    !pending.stops.some(candidate => isEqual(candidate, duty))
  ) {
    return false;
  }
  if (stop.keepStream) return true;
  // Shared evaluator tombstones must commit before this stop releases the
  // stream for a fresh enrollment, including duties in another group.
  return !pendingSelectionStops(kv).some(
    previous =>
      selectionConsumedBy(previous.release) === selection &&
      previous.stop.keepStream &&
      selection.key(previous.stop.binding) === stream,
  );
}

export function acknowledgeSelectionStop(
  kv: SyncKvStorage,
  id: string,
  duty: IRetirementSelectionStop,
) {
  const retirement = readPendingReleaseRetirement(kv, id);
  if (retirement?.phase !== 'selections') return;
  const stops = retirement.stops.filter(candidate => !isEqual(candidate, duty));
  if (stops.length === retirement.stops.length) return;

  // Acknowledgement and removal of the prior interval’s enrollment intent
  // commit together, so a successor can safely register its own start.
  const { release, stop } = duty;
  if (!stop.keepStream) {
    kv.delete(selectionConsumedBy(release).key(stop.binding));
  }
  writePendingReleaseRetirement(kv, id, { ...retirement, stops });
}
