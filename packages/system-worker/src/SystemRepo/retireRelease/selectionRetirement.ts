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

export interface ISelectionStop {
  binding: ISelectionBinding;
  keepStream: boolean;
}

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

function sameSelectionStream(
  prefix: string,
  left: ISelectionBinding,
  right: ISelectionBinding,
) {
  return enrollmentKey(prefix, left) === enrollmentKey(prefix, right);
}

function enrollmentKey(prefix: string, binding: ISelectionBinding) {
  return (
    prefix +
    selectionStreamKey(
      binding,
      prefix === aggregateSelectionPrefix
        ? binding.aggregateVersion
        : binding.serviceVersion,
    )
  );
}

function enrollmentPrefix(release: IOwnerRelease) {
  return 'aggregateName' in release
    ? serviceSelectionPrefix
    : aggregateSelectionPrefix;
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
  const publisher =
    'aggregateName' in subscriber
      ? {
          serviceName: binding.serviceName,
          serviceVersion: binding.serviceVersion,
        }
      : {
          aggregateName: binding.aggregateName,
          aggregateVersion: binding.aggregateVersion,
        };
  if (isReleaseClosed(kv, subscriber) || isReleaseClosed(kv, publisher)) {
    return yield* makeZerospinError('owner-release-retired');
  }
  const spec = yield* getAcceptedSystemSpec({ db, selection: subscriber }).pipe(
    mapParseError({
      code: 'system-spec-invalid',
      prefix: 'Retained SystemSpec is invalid',
    }),
  );
  if (
    !spec ||
    !isSelectionConsumerEligible(
      kv,
      subscriber,
      spec.hash === readCurrentSystemSpecHash(db),
    )
  ) {
    return yield* makeZerospinError('owner-release-not-ready');
  }
  const subscriptions =
    'aggregateName' in subscriber
      ? getServiceSelectionBindings(spec, binding)
      : getAggregateSelectionBindings(spec, binding);
  if (!subscriptions.some(candidate => isEqual(candidate, binding))) {
    return yield* makeZerospinError('selection-binding-mismatch');
  }
  const prefix = enrollmentPrefix(subscriber);
  for (const { release, stops } of readPendingReleaseRetirements(kv)) {
    if (enrollmentPrefix(release) !== prefix) continue;
    if (
      stops.some(
        stop =>
          !stop.keepStream &&
          sameSelectionStream(prefix, stop.binding, binding),
      )
    ) {
      return yield* makeZerospinError({
        code: 'selection-enrollment-stop-pending',
        extra: { retryable: true },
      });
    }
  }
  kv.put(enrollmentKey(prefix, binding), binding);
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

function releaseForBinding(prefix: string, binding: ISelectionBinding) {
  const { aggregateName, aggregateVersion, serviceName, serviceVersion } =
    binding;
  return prefix === aggregateSelectionPrefix
    ? { serviceName, serviceVersion }
    : { aggregateName, aggregateVersion };
}

/** Resolve the exact next evaluator for recoverable registration work. */
export const readEligibleSelectionBinding = Effect.fn(
  'SystemRepo.readEligibleSelectionBinding',
)(function* (
  db: IRetirementCatalog,
  kv: SyncKvStorage,
  binding: ISelectionBinding,
  subscriber: IOwnerRelease,
) {
  const prefix = enrollmentPrefix(subscriber);
  const publisher =
    'aggregateName' in subscriber
      ? {
          serviceName: binding.serviceName,
          serviceVersion: binding.serviceVersion,
        }
      : {
          aggregateName: binding.aggregateName,
          aggregateVersion: binding.aggregateVersion,
        };
  if (isReleaseClosed(kv, publisher)) return undefined;
  const { retained } = yield* readAcceptedSystemSpecs(db);
  const current = readCurrentSystemSpecHash(db);
  const candidates = new Map<string, ISelectionBinding>();
  for (const spec of retained) {
    const bindings =
      'aggregateName' in subscriber
        ? consumersOfServiceSelection(spec, binding)
        : consumersOfAggregateSelection(spec, binding);
    for (const candidate of bindings) {
      if (!sameSelectionStream(prefix, binding, candidate)) continue;
      const evaluator = releaseForBinding(prefix, candidate);
      if (isSelectionConsumerEligible(kv, evaluator, current === spec.hash)) {
        candidates.set(ownerReleaseKey(evaluator), candidate);
      }
    }
  }
  // Preserve an in-flight registration while its exact evaluator is eligible.
  return (
    candidates.get(ownerReleaseKey(subscriber)) ??
    Array.from(candidates.values()).toSorted((left, right) =>
      'aggregateName' in subscriber
        ? left.aggregateVersion - right.aggregateVersion
        : left.serviceVersion - right.serviceVersion,
    )[0]
  );
});

/** Read sharing and prior stops in the same transaction that closes admission. */
export const readSelectionStops = Effect.fn('SystemRepo.readSelectionStops')(
  function* (
    db: IRetirementCatalog,
    kv: SyncKvStorage,
    release: IOwnerRelease,
  ) {
    const prefix = enrollmentPrefix(release);
    const { retained } = yield* readAcceptedSystemSpecs(db);
    const current = readCurrentSystemSpecHash(db);
    const retiringKey = ownerReleaseKey(release);
    const pending = readPendingReleaseRetirements(kv);
    const stops: ISelectionStop[] = [];
    for (const [key, binding] of kv.list<ISelectionBinding>({ prefix })) {
      const lastStopPending = pending.some(
        previous =>
          enrollmentPrefix(previous.release) === prefix &&
          previous.stops.some(
            stop =>
              !stop.keepStream && enrollmentKey(prefix, stop.binding) === key,
          ),
      );
      // A successor cannot obtain an enrollment while the preceding last stop
      // is outstanding, so there is no new start for it to stop.
      if (lastStopPending) continue;
      let retiringBinding: ISelectionBinding | undefined;
      let keepStream = false;
      for (const spec of retained) {
        const consumers =
          'aggregateName' in release
            ? consumersOfServiceSelection(spec, binding)
            : consumersOfAggregateSelection(spec, binding);
        for (const candidate of consumers) {
          if (enrollmentKey(prefix, candidate) !== key) continue;
          const evaluator = releaseForBinding(prefix, candidate);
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
  const prefix = enrollmentPrefix(release);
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
      enrollmentPrefix(previous.release) === prefix &&
      previous.stops.some(
        candidate =>
          candidate.keepStream &&
          sameSelectionStream(prefix, candidate.binding, stop.binding),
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
  const prefix = enrollmentPrefix(release);
  const stops = retirement?.stops.filter(
    candidate => !sameSelectionStream(prefix, candidate.binding, stop.binding),
  );
  if (!retirement || !stops || stops.length === retirement.stops.length) return;

  // The same transaction clears the prior interval's enrollment intent and
  // releases the fence for a successor to record its own enrollment.
  if (!stop.keepStream) kv.delete(enrollmentKey(prefix, stop.binding));
  kv.put(retirementKey, { release, stops });
}
