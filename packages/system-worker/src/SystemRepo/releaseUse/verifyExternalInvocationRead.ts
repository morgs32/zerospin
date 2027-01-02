import type { IDb } from '@zerospin/core/drizzle/types';
import { getDeclaredOwnerRelease } from '@zerospin/core/system/getReleaseDependencies';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeZerospinError, type IZerospinErrorJson } from '@zerospin/error';
import type { IRpcEnvelope } from '@zerospin/logger';
import * as Effect from 'effect/Effect';

import { getAggregateVersionRepo } from '../../AggregateVersionRepo/getAggregateVersionRepo.js';
import type { IExternalInvocationRead } from '../../externalOperations/externalInvocationRead.js';
import type { IInvocationInspection } from '../../externalOperations/invocationStorage.js';
import { getServiceVersionRepo } from '../../ServiceVersionRepo/getServiceVersionRepo.js';
import { getAcceptedSystemSpec } from '../getAcceptedSystemSpec/getAcceptedSystemSpec.js';
import type { systemRepoDbConfig } from '../systemRepoDbConfig.js';

import type { IReleaseUseRegistration } from './releaseUse.js';

/** Match the exact declared alias and method to the assignment the source Repo is executing. */
export const verifyExternalInvocationRead = Effect.fn(
  'SystemRepo.verifyExternalInvocationRead',
)(function* (
  db: IDb<typeof systemRepoDbConfig>,
  systemId: string,
  registration: IReleaseUseRegistration,
  read: IExternalInvocationRead,
) {
  const {
    source,
    parentCommandId,
    operationIndex,
    externalContractName,
    externalContractVersion,
  } = read;
  const destination = registration.release;
  if (
    registration.repoType !== 'ServiceVersionRepo' ||
    !('serviceName' in destination)
  ) {
    return yield* makeZerospinError('external-invocation-read-not-granted');
  }
  const sourceRelease =
    'aggregateId' in source
      ? {
          aggregateName: source.aggregateName,
          aggregateVersion: source.aggregateVersion,
        }
      : source;
  const spec = yield* getAcceptedSystemSpec({ db, selection: sourceRelease });
  if (!spec) {
    return yield* makeZerospinError('external-invocation-read-not-granted');
  }
  const { owner, declared } = getDeclaredOwnerRelease(spec, sourceRelease);
  const dependency =
    owner?.contractVersions[externalContractName]?.[externalContractVersion]
      ?.external?.serviceApis?.[read.alias];
  if (
    declared.external[externalContractName] !== externalContractVersion ||
    dependency?.serviceName !== destination.serviceName ||
    dependency.serviceVersion !== destination.serviceVersion ||
    !dependency.methods.includes(read.method)
  ) {
    return yield* makeZerospinError('external-invocation-read-not-granted');
  }

  const repo =
    'aggregateId' in source
      ? yield* getAggregateVersionRepo({ key: { systemId, ...source } })
      : yield* getServiceVersionRepo({ key: { systemId, ...source } });
  const reply = yield* Effect.promise<
    IRpcEnvelope<IInvocationInspection<unknown>, IZerospinErrorJson>
  >(() => repo.inspectInvocation({ parentCommandId, operationIndex }));
  const { invocation } = yield* readRpcEnvelope(reply);
  if (
    invocation?.status !== 'running' ||
    invocation.externalContractName !== externalContractName ||
    invocation.externalContractVersion !== externalContractVersion
  ) {
    return yield* makeZerospinError('external-invocation-read-not-granted');
  }
  return sourceRelease;
});
