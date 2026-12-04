import type { IOwnerRelease } from '@zerospin/core/system/ownerReleaseDeployment';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import * as Effect from 'effect/Effect';

import { aggregateVersionRepoNameUtils } from '../../AggregateVersionRepo/aggregateVersionRepoName.js';
import { getAggregateVersionRepo } from '../../AggregateVersionRepo/getAggregateVersionRepo.js';
import { getServiceVersionRepo } from '../../ServiceVersionRepo/getServiceVersionRepo.js';
import { serviceVersionRepoNameUtils } from '../../ServiceVersionRepo/serviceVersionRepoName.js';

import {
  registeredReleaseUses,
  releaseUseKey,
  type IPinnedReadCount,
  type IReleaseUseRegistration,
} from './releaseUse.js';

export type IReleaseUseBlocker = IReleaseUseRegistration &
  (
    | { status: 'active'; reads: readonly IPinnedReadCount[] }
    | { status: 'unreachable' }
  );

const inspectPinnedReads = Effect.fn('SystemRepo.inspectPinnedReads')(
  function* (registration: IReleaseUseRegistration) {
    const repo =
      registration.repoType === 'AggregateVersionRepo'
        ? yield* getAggregateVersionRepo({
            key: yield* aggregateVersionRepoNameUtils.parseName(
              registration.repoName,
            ),
          })
        : yield* getServiceVersionRepo({
            key: yield* serviceVersionRepoNameUtils.parseName(
              registration.repoName,
            ),
          });
    return yield* Effect.promise(() =>
      repo.inspectPinnedReads(registration.registrationId),
    ).pipe(Effect.flatMap(readRpcEnvelope));
  },
);

/** Only the registration probed can be cleared by its reply. Other generations use distinct keys. */
export const reconcileReleaseUse = Effect.fn('SystemRepo.reconcileReleaseUse')(
  function* (storage: DurableObjectStorage, release: IOwnerRelease) {
    const blockers: IReleaseUseBlocker[] = [];
    yield* Effect.forEach(
      registeredReleaseUses(storage.kv, release),
      registration =>
        Effect.gen(function* () {
          const inspection = yield* inspectPinnedReads(registration).pipe(
            Effect.catchCause(() => Effect.succeed(null)),
          );
          storage.transactionSync(() => {
            const key = releaseUseKey(registration);
            if (!storage.kv.get(key)) return;
            if (inspection?.durableObjectId !== registration.durableObjectId) {
              blockers.push({ ...registration, status: 'unreachable' });
            } else if (inspection.reads.length) {
              blockers.push({
                ...registration,
                status: 'active',
                reads: inspection.reads,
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
