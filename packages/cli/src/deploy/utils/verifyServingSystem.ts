import {
  OwnerReleaseIdentitySchema,
  SYSTEM_WORKER_STORAGE_LAYOUT,
  systemWorkerStorageLayoutMismatch,
} from '@zerospin/core/system/ownerReleaseDeployment';
import { SystemSpecSchema } from '@zerospin/core/system/SystemSpecSchema';
import type { ISystemApiRpc } from '@zerospin/core/systemApi/ISystemApiRpc';
import type { ISystemGatewayRpc } from '@zerospin/core/systemApi/ISystemGatewayRpc';
import { getApi, type IApi } from '@zerospin/core/utils/getApi/getApi';
import { makeZerospinError, prettyUnknownFailure } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import type {
  IWorkerDeployment,
  IWranglerDeploymentWorkspace,
} from './deploymentTypes.js';
import { openRemoteWorkerBinding } from './openRemoteWorkerBinding.js';
import { retainAgentPlacements } from './prepareAgentWorker.js';
import { readWorkerDeployment } from './readWorkerDeployment.js';
import { readWorkerVersionBindings } from './readWorkerVersionBindings.js';
import { hasServingWorkerVersion } from './stageSystemWorkerUpdate.js';
import {
  canResumeSystemPromotion,
  matchesSystemTrafficIntent,
  type ISystemTrafficIntent,
} from './systemTrafficRecord.js';

export const verifyServingSystem = Effect.fn('verifyServingSystem')(
  function* (props: {
    workspace: IWranglerDeploymentWorkspace;
    deployment: IWorkerDeployment | undefined;
    priorTraffic?: ISystemTrafficIntent;
  }) {
    const { workspace, deployment, priorTraffic } = props;
    const { project } = workspace;
    const workerName = project.generatedConfig.name;
    const versionId = deployment?.versions.find(
      version => version.percentage === 100,
    )?.version_id;
    if (
      !deployment ||
      !versionId ||
      (!hasServingWorkerVersion(deployment, versionId) &&
        !canResumeSystemPromotion(
          deployment,
          priorTraffic,
          project.systemSpec.hash,
        ) &&
        !(
          priorTraffic?.phase === 'stage' &&
          matchesSystemTrafficIntent(deployment, priorTraffic)
        ))
    ) {
      return yield* makeZerospinError({
        code: 'zerospin-serving-deployment-unverified',
        message:
          'Cloudflare did not report a verified serving version for ' +
          workerName +
          '. Observed ' +
          (deployment
            ? deployment.id + ' ' + JSON.stringify(deployment.versions)
            : 'no active deployment') +
          '.',
      });
    }
    const { url, preflight, acceptedOwnerReleases, incumbentSystemSpec } =
      yield* Effect.gen(function* () {
        const url = yield* openRemoteWorkerBinding(workspace, {
          service: workerName,
        });
        const api = yield* getApi<ISystemGatewayRpc>(url)(gateway =>
          gateway.getSystemApi({ zerospinSecretKey: project.keys.secretKey }),
        );
        const preflight = yield* api.preflightDeployment({
          systemSpec: project.systemSpec,
        });
        const acceptedOwnerReleases = yield* Schema.decodeUnknownEffect(
          Schema.Array(OwnerReleaseIdentitySchema),
        )(preflight.acceptedOwnerReleases).pipe(
          Effect.mapError(() =>
            makeZerospinError({
              code: 'zerospin-owner-release-pins-unavailable',
              message:
                'The serving System Worker could not attest the accepted owner Worker pins.',
            }),
          ),
        );
        if (preflight.supportsServiceBranchPaging !== true) {
          const serving = yield* api.makeSystemSpec();
          if (
            Object.keys(serving.services).length > 0 ||
            acceptedOwnerReleases.some(pin => 'serviceName' in pin.release)
          ) {
            return yield* makeZerospinError(
              'service-branch-storage-reset-required',
            );
          }
        }
        // An incumbent can omit a retired, locally registered release from both
        // the serving spec and its owner pins. Only its catalog can attest storage.
        if (preflight.supportsUserBoundActorStorage !== true) {
          return yield* makeZerospinError({
            code: 'actor-user-projection-storage-unverified',
            message:
              'The serving SystemRepo cannot verify that its retained Actor projections use authenticated user IDs.',
          });
        }
        if (preflight.storageLayout !== SYSTEM_WORKER_STORAGE_LAYOUT) {
          return yield* systemWorkerStorageLayoutMismatch(
            'Serving SystemRepo',
            preflight.storageLayout,
          );
        }
        if (preflight.supportsAggregateBranchCheckpoints !== true) {
          yield* verifyAggregateStorageAbsent(api);
        }
        const incumbentSystemSpec = yield* Schema.decodeUnknownEffect(
          Schema.NullOr(SystemSpecSchema),
        )(preflight.incumbentSystemSpec).pipe(
          Effect.mapError(() =>
            makeZerospinError({
              code: 'zerospin-deployment-preflight-rejected',
              message:
                'The serving SystemRepo did not attest its current SystemSpec.',
            }),
          ),
        );
        return { url, preflight, acceptedOwnerReleases, incumbentSystemSpec };
      }).pipe(
        Effect.mapError(cause =>
          makeZerospinError({
            code: 'zerospin-deployment-preflight-rejected',
            message:
              workerName +
              ' deployment ' +
              deployment.id +
              ' version ' +
              versionId +
              ' did not verify System identity or retained compatibility.',
            cause: prettyUnknownFailure(cause),
          }),
        ),
      );
    const current = (yield* readWorkerDeployment(workspace)).deployment;
    if (preflight.versionId !== versionId || current?.id !== deployment.id) {
      return yield* makeZerospinError({
        code: 'zerospin-deployment-changed',
        message:
          'Serving deployment changed during preflight. Expected ' +
          deployment.id +
          ' version ' +
          versionId +
          ', observed ' +
          (current?.id ?? 'none') +
          ' and runtime version ' +
          (preflight.versionId ?? 'none') +
          '.',
      });
    }
    // Verify both ends of the serving bindings before retrying a traffic
    // write and again before accepting an already promoted candidate.
    if (
      priorTraffic?.phase === 'promote' &&
      priorTraffic.preparation?.specHash === project.systemSpec.hash
    ) {
      yield* retainAgentPlacements({
        workspace,
        servingBindings: yield* readWorkerVersionBindings(workspace, versionId),
        incumbentSystemSpec,
        staged: priorTraffic.preparation.agents,
      });
    }
    return {
      deployment,
      url,
      versionId,
      systemId: preflight.systemId,
      bootstrap: preflight.bootstrap,
      incumbentSystemSpec,
      acceptedOwnerReleases,
    };
  },
);

/** An incumbent without a layout attestation can still prove it has no affected storage. */
const verifyAggregateStorageAbsent = Effect.fn('verifyAggregateStorageAbsent')(
  function* (api: IApi<ISystemApiRpc>) {
    const incompatible = () =>
      makeZerospinError({
        code: 'aggregate-branch-storage-unverified',
        message:
          'The serving SystemRepo cannot attest compaction pins for its AggregateChain replay subscribers.',
      });
    const serving = yield* api.makeSystemSpec();
    if (Object.keys(serving.aggregates).length > 0) {
      return yield* incompatible();
    }
    const catalog = yield* api.getRepoTableRows({
      repoType: 'SystemRepo',
      repoName: 'system',
      tableName: 'acceptedSystemSpecs',
    });
    for (const row of catalog.rows) {
      const spec = yield* Schema.decodeUnknownEffect(
        Schema.fromJsonString(SystemSpecSchema),
      )(row.spec).pipe(Effect.mapError(incompatible));
      if (Object.keys(spec.aggregates).length > 0) return yield* incompatible();
    }
    for (const repoType of [
      'AggregateChain',
      'AggregateVersionRepo',
      'AggregateVersionChain',
    ] as const) {
      const registrations = yield* api.getRepoRegistrations({ repoType });
      if (registrations.length > 0) return yield* incompatible();
    }
  },
);
