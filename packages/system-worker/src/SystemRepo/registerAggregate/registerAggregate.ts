import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import {
  selectionStreamKey,
  type ISelectionBinding,
} from '@zerospin/core/models/selectionBinding';
import type { IAggregateId } from '@zerospin/core/models/types';
import type { IOwnerRelease } from '@zerospin/core/system/ownerReleaseDeployment';
import {
  getAggregateSelectionConsumers,
  getServiceSelectionBindings,
} from '@zerospin/core/system/selectionSubscriptions';
import { sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';

import type { IRecoveryRegistry } from '../../makeRecoveryRegistry/makeRecoveryRegistry.js';
import { hasAggregate } from '../hasAggregate/hasAggregate.js';
import {
  subscribeAggregateSelection,
  subscribeServiceSelection,
} from '../initialize/initializeSelections.js';
import { readCurrentSystemSpecHash } from '../requireAcceptedSystemSpec.js';
import { isReleaseClosed } from '../retireRelease/retiredRelease.js';
import {
  authorizeSelectionEnrollment,
  readEligibleSelectionBinding,
} from '../retireRelease/selectionRetirement.js';
import {
  isHistoryOnlyBeforeActivation,
  selectionReadinessKey,
} from '../selectionReadiness.js';
import { systemRepoDbConfig } from '../systemRepoDbConfig.js';

const enrollmentPrefix = 'pending-selection-enrollment/';
const aggregatePrefix = enrollmentPrefix + 'aggregate/';
const servicePrefix = enrollmentPrefix + 'service/';

function hasUnavailableRelease(kv: SyncKvStorage, binding: ISelectionBinding) {
  const { aggregateName, aggregateVersion, serviceName, serviceVersion } =
    binding;
  return (
    isReleaseClosed(kv, { aggregateName, aggregateVersion }) ||
    isReleaseClosed(kv, { serviceName, serviceVersion }) ||
    isHistoryOnlyBeforeActivation(kv, { aggregateName, aggregateVersion }) ||
    isHistoryOnlyBeforeActivation(kv, { serviceName, serviceVersion })
  );
}

type ISelectionEnrollment = {
  binding: ISelectionBinding;
  subscriber: IOwnerRelease;
  catalogHash: string;
  prefix: string;
};

function subscriberVersion(subscriber: IOwnerRelease) {
  return 'aggregateVersion' in subscriber
    ? subscriber.aggregateVersion
    : subscriber.serviceVersion;
}

const registerAggregateTx = makeTx('SystemRepo.registerAggregateTx')(function* (
  tx: ITx<typeof systemRepoDbConfig>,
  props: {
    aggregateName: string;
    aggregateId: IAggregateId;
    kv: SyncKvStorage;
    hash: string | undefined;
    enrollments: ReadonlyMap<string, readonly ISelectionEnrollment[]>;
  },
) {
  const { aggregateName, aggregateId, kv, hash, enrollments } = props;
  // Arming the alarm can yield to a deployment. Recompute the bindings if
  // that deployment took its catalog snapshot before this instance existed.
  if (readCurrentSystemSpecHash(tx) !== hash) return false;
  const inserted = tx
    .insert(systemRepoDbConfig.schema.aggregates)
    .values({ aggregateName, aggregateId })
    .onConflictDoNothing()
    .returning()
    .get();
  if (inserted) {
    for (const candidates of enrollments.values()) {
      // An omitted pending release has never served this subscription. Choose
      // the earliest executable candidate after checking retirement here, so
      // losing the first binding cannot strand another dependent's stream.
      const enrollment = candidates
        .toSorted(
          (left, right) =>
            subscriberVersion(left.subscriber) -
            subscriberVersion(right.subscriber),
        )
        .find(
          ({ binding, catalogHash, subscriber }) =>
            !hasUnavailableRelease(kv, binding) &&
            (catalogHash === hash ||
              kv.get(selectionReadinessKey(subscriber)) !== 'pending'),
        );
      if (enrollment) {
        const { prefix, binding } = enrollment;
        kv.put(prefix + JSON.stringify(binding), binding);
      }
    }
  }
  return true;
});

// Registration needs one declaration per subscribing release. Prefer the
// serving catalog, then the newest accepted declaration for omitted consumers.
// Leave validation of superseded declarations to deployment preflight.
function readSubscriptionCatalogs(
  db: IDb<typeof systemRepoDbConfig>,
  hash: string,
  aggregateName: string,
) {
  const table = systemRepoDbConfig.schema.acceptedSystemSpecs;
  const rows = db
    .select()
    .from(table)
    .where(sql`
      ${table.hash} = ${hash} OR rowid IN (
        SELECT max(c.rowid)
        FROM ${table} AS c, json_each(c.spec, '$.aggregates') AS owner,
             json_each(owner.value, '$.releases') AS release
        WHERE owner.key = ${aggregateName}
          AND json_type(release.value, '$.subscriptions') = 'object'
        GROUP BY release.key HAVING max(c.hash = ${hash}) = 0
        UNION
        SELECT max(c.rowid)
        FROM ${table} AS c, json_each(c.spec, '$.services') AS owner,
             json_each(owner.value, '$.releases') AS release,
             json_each(release.value, '$.subscriptions') AS subscription
        WHERE json_extract(subscription.value, '$.aggregateName') = ${aggregateName}
        GROUP BY owner.key, release.key HAVING max(c.hash = ${hash}) = 0
      )
    `)
    .all();
  return Effect.forEach(rows, row =>
    systemRepoDbConfig.tables.acceptedSystemSpecs.decodeRow(row),
  );
}

/** AggregateChain registers under its startup gate. Persist the enrollment
 * alongside membership and leave all callbacks to the SystemRepo alarm. */
export const registerAggregate = Effect.fn('SystemRepo.registerAggregate')(
  function* (props: {
    db: IDb<typeof systemRepoDbConfig>;
    kv: SyncKvStorage;
    systemId: string;
    aggregateName: string;
    aggregateId: IAggregateId;
    commitWithRecovery: IRecoveryRegistry['commitWithRecovery'];
  }) {
    const { db, kv, systemId, aggregateName, aggregateId, commitWithRecovery } =
      props;
    while (!(yield* hasAggregate({ db, aggregateName, aggregateId }))) {
      // Previously ready consumers remain executable after omission. Only
      // the current catalog may start work for a still-pending consumer.
      const hash = readCurrentSystemSpecHash(db);
      const catalogs =
        hash === undefined
          ? []
          : yield* readSubscriptionCatalogs(db, hash, aggregateName);
      const enrollments = new Map<string, ISelectionEnrollment[]>();
      const add = (
        publisherVersion: number,
        enrollment: ISelectionEnrollment,
      ) => {
        const key =
          enrollment.prefix +
          selectionStreamKey(enrollment.binding, publisherVersion);
        const candidates = enrollments.get(key);
        if (candidates) candidates.push(enrollment);
        else enrollments.set(key, [enrollment]);
      };
      for (const { spec } of catalogs) {
        const releases = spec.aggregates[aggregateName]?.releases ?? {};
        for (const { version: aggregateVersion } of Object.values(releases)) {
          const key = {
            systemId,
            aggregateName,
            aggregateId,
            aggregateVersion,
          };
          for (const route of getAggregateSelectionConsumers(spec, key)) {
            const { serviceName, serviceVersion } = route;
            add(aggregateVersion, {
              binding: { ...route, systemId, aggregateId },
              subscriber: { serviceName, serviceVersion },
              catalogHash: spec.hash,
              prefix: aggregatePrefix,
            });
          }
          for (const binding of getServiceSelectionBindings(spec, key)) {
            add(binding.serviceVersion, {
              binding,
              subscriber: { aggregateName, aggregateVersion },
              catalogHash: spec.hash,
              prefix: servicePrefix,
            });
          }
        }
      }
      const commit = registerAggregateTx(db, {
        aggregateName,
        aggregateId,
        kv,
        hash,
        enrollments,
      });
      const registration = enrollments.size
        ? commitWithRecovery(commit)
        : commit;
      if (yield* registration) return;
    }
  },
);

export function hasPendingSelectionEnrollment(kv: SyncKvStorage) {
  return Array.from(kv.list({ prefix: enrollmentPrefix, limit: 1 })).length > 0;
}

/** Once a source confirms enrollment, its own alarm owns all delivery. Leave
 * only failed requests for retry, even when another subscriber is unavailable. */
export const enrollRegisteredSelections = Effect.fn(
  'SystemRepo.enrollRegisteredSelections',
)(function* (props: { db: IDb<typeof systemRepoDbConfig>; kv: SyncKvStorage }) {
  const { db, kv } = props;
  const authorize = (binding: ISelectionBinding, subscriber: IOwnerRelease) =>
    authorizeSelectionEnrollment(db, { kv, binding, subscriber });
  const enrollments = [
    ...Array.from(
      kv.list<ISelectionBinding>({ prefix: aggregatePrefix }),
      ([key, binding]) => {
        const { serviceName, serviceVersion } = binding;
        return readEligibleSelectionBinding({
          db,
          kv,
          binding,
          subscriber: {
            serviceName,
            serviceVersion,
          },
        }).pipe(
          Effect.flatMap(eligible =>
            eligible
              ? subscribeAggregateSelection({ binding: eligible, authorize })
              : Effect.void,
          ),
          Effect.map(() => kv.delete(key)),
        );
      },
    ),
    ...Array.from(
      kv.list<ISelectionBinding>({ prefix: servicePrefix }),
      ([key, binding]) => {
        const { aggregateName, aggregateVersion } = binding;
        return readEligibleSelectionBinding({
          db,
          kv,
          binding,
          subscriber: {
            aggregateName,
            aggregateVersion,
          },
        }).pipe(
          Effect.flatMap(eligible =>
            eligible
              ? subscribeServiceSelection({ binding: eligible, authorize })
              : Effect.void,
          ),
          Effect.map(() => kv.delete(key)),
        );
      },
    ),
  ];
  const exits = yield* Effect.forEach(enrollments, Effect.exit, {
    concurrency: 8,
  });
  const failure = exits.find(Exit.isFailure);
  if (failure) return yield* Effect.failCause(failure.cause);
});
