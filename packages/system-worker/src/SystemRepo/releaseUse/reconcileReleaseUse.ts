import type { IOwnerRelease } from '@zerospin/core/system/ownerReleaseDeployment';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';

import { aggregateVersionRepoNameUtils } from '../../AggregateVersionRepo/aggregateVersionRepoName.js';
import { getAggregateVersionRepo } from '../../AggregateVersionRepo/getAggregateVersionRepo.js';
import { getServiceVersionRepo } from '../../ServiceVersionRepo/getServiceVersionRepo.js';
import { serviceVersionRepoNameUtils } from '../../ServiceVersionRepo/serviceVersionRepoName.js';

import type { IChainWorkStep } from './makeChainReleaseWork.js';
import {
  registeredReleaseUses,
  releaseUseKey,
  type IPinnedReadCount,
  type IReleaseUseRegistration,
} from './releaseUse.js';

export type IReleaseUseBlocker = IReleaseUseRegistration &
  (
    | { status: 'active'; reads: readonly IPinnedReadCount[]; work?: never }
    | { status: 'active'; work: readonly IChainWorkStep[]; reads?: never }
    | { status: 'unreachable' }
  );

const inspectReleaseUse = Effect.fn('SystemRepo.inspectReleaseUse')(function* (
  registration: IReleaseUseRegistration,
) {
  const { release, repoType, repoName, registrationId } = registration;
  if (repoType === 'AggregateChain' || repoType === 'ServiceChain') {
    const chain =
      repoType === 'AggregateChain'
        ? env.AGGREGATE_CHAIN.getByName(repoName)
        : env.SERVICE_CHAIN.getByName(repoName);
    const version =
      'aggregateName' in release
        ? release.aggregateVersion
        : release.serviceVersion;
    const inspection = yield* Effect.promise(() =>
      chain.inspectReleaseWork(version, registrationId),
    ).pipe(Effect.flatMap(readRpcEnvelope));
    return Array.isArray(inspection.work) ? inspection : null;
  }
  const repo =
    repoType === 'AggregateVersionRepo'
      ? yield* getAggregateVersionRepo({
          key: yield* aggregateVersionRepoNameUtils.parseName(repoName),
        })
      : yield* getServiceVersionRepo({
          key: yield* serviceVersionRepoNameUtils.parseName(repoName),
        });
  const inspection = yield* Effect.promise(() =>
    repo.inspectPinnedReads(registrationId),
  ).pipe(Effect.flatMap(readRpcEnvelope));
  return Array.isArray(inspection.reads) ? inspection : null;
});

/**
 * Inspect the registrations present at the start of this pass. A concurrent
 * registration has its own key and survives a delayed idle reply.
 */
export const reconcileReleaseUse = Effect.fn('SystemRepo.reconcileReleaseUse')(
  function* (storage: DurableObjectStorage, release: IOwnerRelease) {
    const blockers: IReleaseUseBlocker[] = [];
    yield* Effect.forEach(
      registeredReleaseUses(storage.kv, release),
      registration =>
        Effect.gen(function* () {
          const inspection = yield* inspectReleaseUse(registration).pipe(
            Effect.catchCause(() => Effect.succeed(null)),
          );
          storage.transactionSync(() => {
            const key = releaseUseKey(registration);
            if (!storage.kv.get(key)) return;
            if (inspection?.durableObjectId !== registration.durableObjectId) {
              blockers.push({ ...registration, status: 'unreachable' });
            } else if ('reads' in inspection && inspection.reads.length) {
              blockers.push({
                ...registration,
                status: 'active',
                reads: inspection.reads,
              });
            } else if ('work' in inspection && inspection.work.length) {
              blockers.push({
                ...registration,
                status: 'active',
                work: inspection.work,
              });
            } else {
              storage.kv.delete(key);
            }
          });
        }),
      { concurrency: 'unbounded' },
    );
    return blockers;
  },
);
