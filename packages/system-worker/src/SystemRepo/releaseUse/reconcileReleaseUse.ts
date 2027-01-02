import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';

import { aggregateActorVersionRepoNameUtils } from '../../AggregateActorVersionRepo/aggregateActorVersionRepoName.js';
import { aggregateVersionRepoNameUtils } from '../../AggregateVersionRepo/aggregateVersionRepoName.js';
import { getAggregateVersionRepo } from '../../AggregateVersionRepo/getAggregateVersionRepo.js';
import {
  getAggregateActorVersionRepo,
  getServiceActorVersionRepo,
} from '../../ownerOperations/releaseRepoNamespaces.js';
import { serviceActorVersionRepoNameUtils } from '../../ServiceActorVersionRepo/serviceActorVersionRepoName.js';
import { getServiceVersionRepo } from '../../ServiceVersionRepo/getServiceVersionRepo.js';
import { serviceVersionRepoNameUtils } from '../../ServiceVersionRepo/serviceVersionRepoName.js';

import type { IChainWorkStep } from './makeChainReleaseWork.js';
import {
  releaseUseKey,
  type IPinnedReadCount,
  type IPinnedReadRepoType,
  type IReleaseUseRegistration,
} from './releaseUse.js';

export type IReleaseUseBlocker = IReleaseUseRegistration &
  (
    | { status: 'active'; reads: readonly IPinnedReadCount[]; work?: never }
    | { status: 'active'; work: readonly IChainWorkStep[]; reads?: never }
    | { status: 'unreachable' }
  );

const getPinnedReadOwner = Effect.fn('SystemRepo.getPinnedReadOwner')(
  function* (repoType: IPinnedReadRepoType, repoName: string) {
    switch (repoType) {
      case 'AggregateVersionRepo':
        return yield* getAggregateVersionRepo({
          key: yield* aggregateVersionRepoNameUtils.parseName(repoName),
        });
      case 'ServiceVersionRepo':
        return yield* getServiceVersionRepo({
          key: yield* serviceVersionRepoNameUtils.parseName(repoName),
        });
      case 'AggregateActorVersionRepo':
        return yield* getAggregateActorVersionRepo({
          key: yield* aggregateActorVersionRepoNameUtils.parseName(repoName),
        });
      case 'ServiceActorVersionRepo':
        return yield* getServiceActorVersionRepo({
          key: yield* serviceActorVersionRepoNameUtils.parseName(repoName),
        });
      default:
        return yield* Effect.die(
          new Error(
            `Unexpected pinned read owner: ${repoType satisfies never}`,
          ),
        );
    }
  },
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
  const repo = yield* getPinnedReadOwner(repoType, repoName);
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
  function* (
    storage: Pick<DurableObjectStorage, 'kv' | 'transactionSync'>,
    registrations: readonly IReleaseUseRegistration[],
  ) {
    const blockers: IReleaseUseBlocker[] = [];
    yield* Effect.forEach(
      registrations,
      registration =>
        Effect.gen(function* () {
          const inspection = yield* inspectReleaseUse(registration).pipe(
            Effect.timeout('30 seconds'),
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
