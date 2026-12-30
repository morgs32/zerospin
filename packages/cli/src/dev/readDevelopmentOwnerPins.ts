import path from 'node:path';

import {
  OwnerReleaseIdentitySchema,
  SYSTEM_WORKER_STORAGE_LAYOUT,
  systemWorkerStorageLayoutMismatch,
} from '@zerospin/core/system/ownerReleaseDeployment';
import type { ISystemGatewayRpc } from '@zerospin/core/systemApi/ISystemGatewayRpc';
import { getApi } from '@zerospin/core/utils/getApi/getApi';
import {
  makeZerospinError,
  prettyUnknownFailure,
  type IAnyError,
} from '@zerospin/error';
import type * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';
import * as FileSystem from 'effect/FileSystem';
import * as Schema from 'effect/Schema';

import { verifySubscriptionCatalog } from '../deploy/utils/verifySubscriptionCatalog.js';

import type { loadDevelopmentProject } from './loadDevelopmentProject.js';
import {
  openDevelopmentWorker,
  type IDevelopmentWorkerWorkspace,
} from './openDevelopmentWorker.js';
import { snapshotDevelopmentSystemRepo } from './snapshotDevelopmentSystemRepo.js';

/** Read the selected history's catalog before opening any serving Worker. */
export const readDevelopmentOwnerPins = Effect.fn('readDevelopmentOwnerPins')(
  function* (
    project: Effect.Success<ReturnType<typeof loadDevelopmentProject>>,
    workspace: IDevelopmentWorkerWorkspace & { versionId: string },
    stopped: Deferred.Deferred<void, IAnyError>,
  ) {
    const [configPath] = workspace.configPaths;
    if (!configPath || workspace.configPaths.length !== 1) {
      return yield* makeZerospinError({
        code: 'zerospin-dev-config-failed',
        message: 'Local catalog preflight requires one bootstrap SystemWorker.',
      });
    }
    const snapshotFailed = (cause: unknown) =>
      makeZerospinError({
        code: 'zerospin-dev-catalog-snapshot-failed',
        message:
          'Could not snapshot the local SystemRepo for catalog preflight.',
        cause: prettyUnknownFailure(cause),
      });
    const fileSystem = yield* FileSystem.FileSystem;
    const persistPath = yield* fileSystem
      .makeTempDirectoryScoped({
        directory: path.dirname(configPath),
        prefix: 'catalog-preflight-',
      })
      .pipe(Effect.mapError(snapshotFailed));
    // Node's online backup cannot be aborted. Close the source before scope cleanup.
    yield* Effect.tryPromise({
      try: () =>
        snapshotDevelopmentSystemRepo(
          workspace.persistPath,
          persistPath,
          path.parse(configPath).name,
        ),
      catch: snapshotFailed,
    }).pipe(Effect.uninterruptible);
    const apiUrl = yield* openDevelopmentWorker(
      project,
      {
        ...workspace,
        persistPath,
        environment: {
          ...workspace.environment,
          WRANGLER_REGISTRY_PATH: path.join(persistPath, 'registry'),
        },
      },
      stopped,
      'bootstrap',
    );
    const api = yield* getApi<ISystemGatewayRpc>(apiUrl)(gateway =>
      gateway.getSystemApi({ zerospinSecretKey: 'sk_dev' }),
    );
    const response = yield* api
      .preflightDeployment({ systemSpec: project.systemSpec })
      .pipe(
        Effect.mapError(cause => makeZerospinError(cause)),
        Effect.timeoutOrElse({
          duration: '30 seconds',
          orElse: () =>
            Effect.fail(
              makeZerospinError({
                code: 'zerospin-deployment-preflight-rejected',
                message: 'Timed out reading the local SystemRepo catalog.',
              }),
            ),
        }),
      );
    if (response.storageLayout !== SYSTEM_WORKER_STORAGE_LAYOUT) {
      return yield* systemWorkerStorageLayoutMismatch(
        'Local SystemRepo',
        response.storageLayout,
      );
    }
    if (response.supportsUserBoundActorStorage !== true) {
      return yield* makeZerospinError({
        code: 'actor-user-projection-storage-unverified',
        message:
          'The local SystemRepo could not verify its retained Actor projection layout.',
      });
    }
    yield* verifySubscriptionCatalog(response);
    const preflight = yield* Schema.decodeUnknownEffect(
      Schema.Struct({
        bootstrap: Schema.Literal(true),
        versionId: Schema.Literal(workspace.versionId),
        acceptedOwnerReleases: Schema.Array(OwnerReleaseIdentitySchema),
      }),
    )(response).pipe(
      Effect.mapError(() =>
        makeZerospinError({
          code: 'zerospin-owner-release-pins-unavailable',
          message:
            'The local bootstrap SystemWorker could not attest the retained owner Worker pins.',
        }),
      ),
    );
    if (
      preflight.acceptedOwnerReleases.some(
        pin => pin.systemId !== response.systemId,
      )
    ) {
      return yield* makeZerospinError({
        code: 'zerospin-owner-release-pins-invalid',
        message:
          'The local SystemRepo catalog contains an owner Worker pin for another System.',
      });
    }
    return {
      systemId: response.systemId,
      accepted: preflight.acceptedOwnerReleases,
    };
  },
  Effect.scoped,
);
