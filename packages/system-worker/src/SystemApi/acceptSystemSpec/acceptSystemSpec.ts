import {
  SYSTEM_WORKER_STORAGE_LAYOUT,
  systemWorkerStorageLayoutMismatch,
} from '@zerospin/core/system/ownerReleaseDeployment';
import { AcceptSystemSpecArgsSchema } from '@zerospin/core/systemApi/DeploymentWorkerVersionArgsSchema';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { isZerospinError, makeZerospinError } from '@zerospin/error';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';

import { getSystemSpec } from '../../getSystemSpec/getSystemSpec.js';
import { rpcMethod, rpcRequestSchema } from '../../makeRpcApi/makeRpcApi.js';
import { SystemRepos } from '../../repoServices/SystemRepos.js';
import { SYSTEM_REPO_PREFLIGHT_PREFIX } from '../../SystemRepo/preflightAcceptedSystemSpec.js';
import { requireWorkerVersion } from '../../workerConfiguration/requireWorkerVersion.js';
import { listPinnedOwnerReleases } from '../../workerConfiguration/workerConfiguration.js';
import { Initialized } from '../Initialized.js';

/** Schema-backed SystemApi.acceptSystemSpec boundary; domain work starts after decoding. */
export const acceptSystemSpec = rpcMethod({
  name: 'SystemApi.acceptSystemSpec',
  schema: rpcRequestSchema(AcceptSystemSpecArgsSchema),
  parseError: {
    code: 'system-api-arguments-invalid',
    prefix: 'SystemApi.acceptSystemSpec received invalid arguments',
  },
  linked: true,
})(
  function* ([deployment]) {
    const authResults = yield* Initialized;
    yield* requireWorkerVersion(
      deployment?.expectedVersionId,
      env.ZEROSPIN_VERSION_METADATA?.id,
    );

    if (env.ZEROSPIN_DEPLOYMENT_BOOTSTRAP === true) {
      return yield* makeZerospinError({
        code: 'zerospin-owner-release-pins-unavailable',
        message:
          'Deploy and verify the System Worker candidate before acceptance.',
      });
    }
    const spec = yield* getSystemSpec();
    const {
      ZEROSPIN_DEV_STARTUP_SPEC_HASH: startupSpecHash,
      ZEROSPIN_ENVIRONMENT: environment,
    } = env;
    // Check the same executing spec that acceptance would persist.
    if (
      environment === 'dev' &&
      startupSpecHash !== undefined &&
      spec.hash !== startupSpecHash
    ) {
      return yield* makeZerospinError({
        code: 'zerospin-dev-system-spec-changed',
        message:
          'SystemSpec changed. Finish your edits, then restart zerospin dev.',
      });
    }
    const systemRepos = yield* SystemRepos;
    const systemRepo = yield* systemRepos.getRepo({
      key: { systemId: authResults.systemId },
    });
    return yield* Effect.gen(function* () {
      const storageLayout = yield* Effect.tryPromise({
        try: () => systemRepo.getSystemWorkerStorageLayout(),
        catch: error =>
          error instanceof Error &&
          error.message.includes('getSystemWorkerStorageLayout')
            ? systemWorkerStorageLayoutMismatch('Serving SystemRepo', undefined)
            : error,
      });
      if (storageLayout !== SYSTEM_WORKER_STORAGE_LAYOUT) {
        return yield* systemWorkerStorageLayoutMismatch(
          'Serving SystemRepo',
          storageLayout,
        );
      }
      // The serving Repo must implement the current layout. Its registration
      // gate rechecks the live schema and markers before committing the spec.
      return yield* Effect.tryPromise({
        try: () =>
          systemRepo.registerSystemSpec({
            spec,
            ownerReleases: listPinnedOwnerReleases(),
            reviewed: deployment?.reviewed,
          }),
        catch: error => error,
      });
    }).pipe(
      Effect.catch(error => {
        if (isZerospinError(error)) return Effect.fail(error);
        if (!(error instanceof Error)) return Effect.die(error);
        const prefix = error.message.indexOf(SYSTEM_REPO_PREFLIGHT_PREFIX);
        if (prefix === -1) return Effect.die(error);
        const failure = error.message.slice(
          prefix + SYSTEM_REPO_PREFLIGHT_PREFIX.length,
        );
        const separator = failure.indexOf(': ');
        const code = failure.slice(0, separator);
        if (
          code !== 'system-spec-invalid' &&
          code !== 'aggregate-branch-storage-reset-required' &&
          code !== 'service-branch-storage-reset-required' &&
          code !== 'actor-user-projection-storage-reset-required' &&
          code !== 'system-spec-version-mismatch' &&
          code !== 'recorded-command-storage-reset-required' &&
          code !== 'aggregate-history-storage-incompatible' &&
          code !== 'system-worker-storage-layout-incompatible'
        ) {
          return Effect.die(error);
        }
        return Effect.fail(
          makeZerospinError({ code, message: failure.slice(separator + 2) }),
        );
      }),
      Effect.flatMap(readRpcEnvelope),
    );
  },
  {
    onSuccess: success => ({ _tag: 'Success' as const, success }),
    onFailure: failure => ({ _tag: 'Failure' as const, failure }),
  },
);
