import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import type { ISelectionBinding } from '@zerospin/core/models/selectionBinding';
import type { IAggregateId } from '@zerospin/core/models/types';
import {
  getAggregateSelectionSubscriptions,
  getServiceSelectionSubscriptions,
} from '@zerospin/core/system/selectionSubscriptions';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';

import type { IRecoveryRegistry } from '../../makeRecoveryRegistry/makeRecoveryRegistry.js';
import { getAcceptedSystemSpec } from '../getAcceptedSystemSpec/getAcceptedSystemSpec.js';
import { hasAggregate } from '../hasAggregate/hasAggregate.js';
import {
  subscribeAggregateSelection,
  subscribeServiceSelection,
} from '../initialize/initializeSelections.js';
import { readCurrentSystemSpecHash } from '../requireAcceptedSystemSpec.js';
import { systemRepoDbConfig } from '../systemRepoDbConfig.js';

const enrollmentPrefix = 'pending-selection-enrollment/';
const aggregatePrefix = enrollmentPrefix + 'aggregate/';
const servicePrefix = enrollmentPrefix + 'service/';

const registerAggregateTx = makeTx('SystemRepo.registerAggregateTx')(function* (
  tx: ITx<typeof systemRepoDbConfig>,
  props: {
    aggregateName: string;
    aggregateId: IAggregateId;
    kv: SyncKvStorage;
    hash: string | undefined;
    publications: ISelectionBinding[];
    imports: ISelectionBinding[];
  },
) {
  const { aggregateName, aggregateId, kv, hash, publications, imports } = props;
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
    for (const binding of publications) {
      kv.put(aggregatePrefix + JSON.stringify(binding), binding);
    }
    for (const binding of imports) {
      kv.put(servicePrefix + JSON.stringify(binding), binding);
    }
  }
  return true;
});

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
      const spec = yield* getAcceptedSystemSpec({ db, selection: undefined });
      const publications: ISelectionBinding[] = [];
      const imports: ISelectionBinding[] = [];
      if (spec) {
        const releases = spec.aggregates[aggregateName]?.releases ?? {};
        for (const { version } of Object.values(releases)) {
          const key = {
            systemId,
            aggregateName,
            aggregateId,
            aggregateVersion: version,
          };
          publications.push(...getAggregateSelectionSubscriptions(spec, key));
          imports.push(...getServiceSelectionSubscriptions(spec, key));
        }
      }
      const commit = registerAggregateTx(db, {
        aggregateName,
        aggregateId,
        kv,
        hash: spec?.hash,
        publications,
        imports,
      });
      const registration =
        publications.length || imports.length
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
)(function* (kv: SyncKvStorage) {
  const enrollments = [
    ...Array.from(
      kv.list<ISelectionBinding>({ prefix: aggregatePrefix }),
      ([key, binding]) =>
        subscribeAggregateSelection(binding).pipe(
          Effect.map(() => kv.delete(key)),
        ),
    ),
    ...Array.from(
      kv.list<ISelectionBinding>({ prefix: servicePrefix }),
      ([key, binding]) =>
        subscribeServiceSelection(binding).pipe(
          Effect.map(() => kv.delete(key)),
        ),
    ),
  ];
  const exits = yield* Effect.forEach(enrollments, Effect.exit, {
    concurrency: 8,
  });
  const failure = exits.find(Exit.isFailure);
  if (failure) return yield* Effect.failCause(failure.cause);
});
