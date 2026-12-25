import { VersionSchema } from '@zerospin/core/declaration/VersionSchema';
import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import {
  ensureZerospinError,
  makeZerospinError,
  mapParseError,
} from '@zerospin/error';
import { isNotNull, ne, sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { isEqual } from 'es-toolkit';

import { HostedCatalogCommitSchema } from '../../hostedDeploymentAttempt.js';
import type { IRecoveryRegistry } from '../../makeRecoveryRegistry/makeRecoveryRegistry.js';
import { compactServiceHistory } from '../compactServiceHistory.js';
import { serviceChainDbConfig } from '../serviceChainDbConfig.js';

const enrollmentKey = 'hosted-service-enrollment';
const ServiceEnrollment = Schema.Struct({
  ...HostedCatalogCommitSchema.fields,
  releases: Schema.Array(
    Schema.Struct({
      version: VersionSchema,
      branchFrom: Schema.optionalKey(VersionSchema),
      rebuildFrom: Schema.optionalKey(VersionSchema),
    }),
  ),
});
export type IServiceEnrollment = typeof ServiceEnrollment.Type;

export function pendingServiceBranches(db: IDb) {
  const { replaySubscribers } = serviceChainDbConfig.schema;
  return db
    .select({ serviceVersion: replaySubscribers.serviceVersion })
    .from(replaySubscribers)
    .where(isNotNull(replaySubscribers.pendingBranchFloor));
}

export function reserveServiceRelease(
  tx: ITx,
  release: IServiceEnrollment['releases'][number],
  listed: boolean,
) {
  const { admissionPosition, finalizedPosition, replaySubscribers } =
    serviceChainDbConfig.schema;
  tx.insert(replaySubscribers)
    .values({
      serviceVersion: release.version,
      listed,
      acknowledgedServiceIndex: 0,
      initializationThroughIndex:
        release.rebuildFrom === undefined
          ? 0
          : (tx.select().from(admissionPosition).get()?.lastIndex ?? 0),
      pendingBranchFloor:
        release.branchFrom === undefined
          ? null
          : (tx.select().from(finalizedPosition).get()?.compactedThroughIndex ??
            0),
    })
    .onConflictDoNothing()
    .run();
}

/** Membership governs ordinary replay. An omitted branch keeps its floor until import commits. */
export function applyServiceMembership(
  tx: ITx,
  releases: IServiceEnrollment['releases'],
) {
  const { replaySubscribers } = serviceChainDbConfig.schema;
  // Bind the inventory once per expression, independent of the number of releases.
  const versions = JSON.stringify(releases.map(release => release.version));
  const listed = sql`${replaySubscribers.serviceVersion} in (select value from json_each(${versions}))`;
  tx.update(replaySubscribers)
    .set({ listed })
    .where(ne(replaySubscribers.listed, sql`(${listed})`))
    .run();
  for (const release of releases) reserveServiceRelease(tx, release, true);
  compactServiceHistory(tx);
}

export const enrollServiceReleases = Effect.fn(
  'ServiceChain.enrollServiceReleases',
)(function* (props: {
  activate: () => Promise<void>;
  db: IDb;
  kv: DurableObjectStorage['kv'];
  recoveryRegistry: IRecoveryRegistry;
  input: IServiceEnrollment;
}) {
  const { db, kv, recoveryRegistry, input } = props;
  const request = yield* Schema.decodeUnknownEffect(ServiceEnrollment)(input, {
    onExcessProperty: 'error',
  }).pipe(
    mapParseError({
      code: 'service-replay-enrollment-failed',
      prefix: 'Invalid Service enrollment',
    }),
  );
  yield* Effect.promise(props.activate);
  return yield* Effect.try({
    try: () =>
      db.transaction(tx => {
        const current = readServiceEnrollment(kv);
        if (current && current.catalogOrder >= request.catalogOrder) {
          if (
            current.catalogOrder === request.catalogOrder &&
            !isEqual(current, request)
          ) {
            throw makeZerospinError({
              code: 'service-replay-enrollment-failed',
              message: 'Conflicting membership for the same catalog order.',
            });
          }
          return {
            catalogOrder: current.catalogOrder,
            acceptanceOrder: current.acceptanceOrder,
            attemptId: current.attemptId,
          };
        }
        applyServiceMembership(tx, request.releases);
        kv.put(enrollmentKey, request);
        return {
          catalogOrder: request.catalogOrder,
          acceptanceOrder: request.acceptanceOrder,
          attemptId: request.attemptId,
        };
      }),
    catch: error =>
      ensureZerospinError({ code: 'service-replay-enrollment-failed', error }),
  }).pipe(recoveryRegistry.commitWithRecovery);
});

export function readServiceEnrollment(kv: DurableObjectStorage['kv']) {
  return kv.get<IServiceEnrollment>(enrollmentKey);
}
