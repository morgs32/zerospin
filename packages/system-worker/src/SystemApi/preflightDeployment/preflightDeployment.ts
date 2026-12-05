import {
  SYSTEM_WORKER_STORAGE_LAYOUT,
  systemWorkerStorageLayoutMismatch,
} from '@zerospin/core/system/ownerReleaseDeployment';
import { SystemSpecSchema } from '@zerospin/core/system/SystemSpecSchema';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { ensureZerospinError, makeZerospinError } from '@zerospin/error';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { getSystemSpec } from '../../getSystemSpec/getSystemSpec.js';
import { rpcMethod, rpcRequestSchema } from '../../makeRpcApi/makeRpcApi.js';
import { SystemRepos } from '../../repoServices/SystemRepos.js';
import { getInstanceSystemId } from '../../workerConfiguration/getInstanceSystemId.js';
import { Initialized } from '../Initialized.js';

/** Check the authenticated serving System identity and retained catalog. */
export const preflightDeployment = rpcMethod({
  name: 'SystemApi.preflightDeployment',
  schema: rpcRequestSchema(
    Schema.mutable(
      Schema.Tuple([
        Schema.Struct({
          systemSpec: SystemSpecSchema,
        }),
      ]),
    ),
  ),
  parseError: {
    code: 'system-api-arguments-invalid',
    prefix: 'SystemApi.preflightDeployment received invalid arguments',
  },
  linked: true,
})(
  function* ([{ systemSpec }]) {
    const initialized = yield* Initialized;
    const servingSpec = yield* getSystemSpec();
    if (
      initialized.systemId !== getInstanceSystemId() ||
      systemSpec.systemName !== servingSpec.systemName
    ) {
      return yield* makeZerospinError({
        code: 'zerospin-deployment-system-identity-mismatch',
        message:
          'The proposed System name or ID differs from the running System.',
      });
    }
    const repos = yield* SystemRepos;
    const repo = yield* repos.getRepo({
      key: { systemId: initialized.systemId },
    });
    const preflight = yield* Effect.tryPromise({
      try: () => repo.preflightDeployment(systemSpec),
      catch: error =>
        ensureZerospinError({
          code: 'zerospin-deployment-system-repo-unavailable',
          error,
          message: `SystemRepo.preflightDeployment could not read the retained catalog. ${error instanceof Error ? error.message : String(error)}`,
        }),
    });
    const catalog = yield* readRpcEnvelope(preflight);
    const branchCheckpointStorage = yield* Effect.tryPromise({
      try: () => repo.hasAggregateBranchCheckpointStorage(),
      catch: () =>
        makeZerospinError('zerospin-deployment-system-repo-unavailable'),
    });
    if (!branchCheckpointStorage) {
      return yield* makeZerospinError(
        'aggregate-branch-storage-reset-required',
      );
    }
    const pageableStorage = yield* Effect.tryPromise({
      try: () => repo.hasPageableServiceStorage(),
      catch: () => makeZerospinError('service-branch-storage-reset-required'),
    });
    if (!pageableStorage) {
      return yield* makeZerospinError('service-branch-storage-reset-required');
    }
    const userBoundStorage = yield* Effect.tryPromise({
      try: () => repo.hasUserBoundActorStorage(),
      catch: () =>
        makeZerospinError('zerospin-deployment-system-repo-unavailable'),
    });
    if (!userBoundStorage) {
      return yield* makeZerospinError(
        'actor-user-projection-storage-reset-required',
      );
    }
    const storageLayout = yield* Effect.tryPromise({
      try: () => repo.getSystemWorkerStorageLayout(),
      catch: () => systemWorkerStorageLayoutMismatch('SystemRepo', undefined),
    });
    if (storageLayout !== SYSTEM_WORKER_STORAGE_LAYOUT) {
      return yield* systemWorkerStorageLayoutMismatch(
        'SystemRepo',
        storageLayout,
      );
    }
    return {
      storageLayout,
      supportsUserBoundActorStorage: true as const,
      versionId: env.ZEROSPIN_VERSION_METADATA?.id ?? null,
      systemId: getInstanceSystemId(),
      bootstrap: env.ZEROSPIN_DEPLOYMENT_BOOTSTRAP === true,
      supportsAggregateBranchCheckpoints: true as const,
      supportsServiceBranchPaging: true as const,
      ...catalog,
    };
  },
  {
    onSuccess: success => ({ _tag: 'Success' as const, success }),
    onFailure: failure => ({ _tag: 'Failure' as const, failure }),
  },
);
