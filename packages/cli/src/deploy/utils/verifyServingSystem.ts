import {
  getOwnerReleaseBindingName,
  matchesReviewedCatalog,
  OwnerReleaseIdentitySchema,
  SYSTEM_WORKER_STORAGE_LAYOUT,
  systemWorkerStorageLayoutMismatch,
  type IReviewedCatalog,
} from '@zerospin/core/system/ownerReleaseDeployment';
import { SystemSpecSchema } from '@zerospin/core/system/SystemSpecSchema';
import type { ISystemApiRpc } from '@zerospin/core/systemApi/ISystemApiRpc';
import type { ISystemGatewayRpc } from '@zerospin/core/systemApi/ISystemGatewayRpc';
import { getApi, type IApi } from '@zerospin/core/utils/getApi/getApi';
import { makeZerospinError, prettyUnknownFailure } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { isEqual } from 'es-toolkit';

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
  type ISystemPreparation,
  type ISystemTrafficIntent,
} from './systemTrafficRecord.js';

// The acceptance reply may be lost. Only this exact candidate can add its
// prepared pins, and it cannot replace any previously accepted binding.
function acceptedPromotionCatalog(preparation: ISystemPreparation) {
  const { reviewed, specHash, ownerReleases } = preparation;
  const pins = new Map(
    reviewed.acceptedOwnerReleases.map(pin => [
      getOwnerReleaseBindingName(pin.release),
      pin,
    ]),
  );
  for (const pin of ownerReleases) {
    const name = getOwnerReleaseBindingName(pin.release);
    const retained = pins.get(name);
    if (retained && !isEqual(retained, pin)) return undefined;
    pins.set(name, pin);
  }
  return {
    systemId: reviewed.systemId,
    incumbentSpecHash: specHash,
    acceptedOwnerReleases: [...pins.values()],
  };
}

export const verifyServingSystem = Effect.fn('verifyServingSystem')(
  function* (props: {
    workspace: IWranglerDeploymentWorkspace;
    deployment: IWorkerDeployment | undefined;
    priorTraffic?: ISystemTrafficIntent;
    reviewed?: IReviewedCatalog;
  }) {
    const { workspace, deployment, priorTraffic, reviewed } = props;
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
        // The incumbent validates with its own schema. Retired declarations
        // must also decode with the candidate's schema before traffic moves.
        // An empty catalog needs no inspection or Repo activation.
        const checkpoints =
          preflight.supportsAggregateBranchCheckpoints === true;
        if (incumbentSystemSpec || !checkpoints) {
          yield* verifyRetainedDeclarations(api, checkpoints);
        }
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
    const recovery =
      priorTraffic?.phase === 'promote' ? priorTraffic.preparation : undefined;
    const expected = reviewed ?? recovery?.reviewed;
    const catalog = {
      systemId: preflight.systemId,
      incumbentSystemSpec,
      acceptedOwnerReleases,
    };
    if (
      expected &&
      !matchesReviewedCatalog({ ...catalog, reviewed: expected })
    ) {
      const accepted =
        recovery &&
        priorTraffic &&
        matchesSystemTrafficIntent(deployment, priorTraffic) &&
        incumbentSystemSpec?.hash === recovery.specHash &&
        recovery.specHash !== expected.incumbentSpecHash &&
        acceptedPromotionCatalog(recovery);
      if (
        !accepted ||
        !matchesReviewedCatalog({ ...catalog, reviewed: accepted })
      ) {
        return yield* makeZerospinError({
          code: 'zerospin-deployment-changed',
          message:
            'The serving System identity, current SystemSpec or accepted owner pins changed since review.',
        });
      }
    }
    // Verify both ends of the serving bindings before retrying a traffic
    // write and again before accepting an already promoted candidate.
    if (recovery?.specHash === project.systemSpec.hash) {
      yield* retainAgentPlacements({
        workspace,
        servingBindings: yield* readWorkerVersionBindings(workspace, versionId),
        incumbentSystemSpec,
        staged: recovery.agents,
      });
    }
    return {
      deployment,
      url,
      versionId,
      bootstrap: preflight.bootstrap,
      ...catalog,
    };
  },
);

/** An incumbent without checkpoint support must also prove it has no Aggregate storage. */
const verifyRetainedDeclarations = Effect.fn('verifyRetainedDeclarations')(
  function* (api: IApi<ISystemApiRpc>, supportsCheckpoints: boolean) {
    const incompatible = () =>
      makeZerospinError({
        code: 'aggregate-branch-storage-unverified',
        message:
          'The serving SystemRepo cannot attest compaction pins for its AggregateChain replay subscribers.',
      });
    const catalog = yield* api.getRepoTableRows({
      repoType: 'SystemRepo',
      repoName: 'system',
      tableName: 'acceptedSystemSpecs',
    });
    for (const row of catalog.rows) {
      const spec = yield* Schema.decodeUnknownEffect(
        Schema.fromJsonString(SystemSpecSchema),
      )(row.spec).pipe(
        Effect.mapError(() =>
          supportsCheckpoints
            ? makeZerospinError({
                code: 'system-spec-invalid',
                message:
                  'The candidate cannot read a retained SystemSpec in the serving catalog.',
              })
            : incompatible(),
        ),
      );
      if (!supportsCheckpoints && Object.keys(spec.aggregates).length > 0) {
        return yield* incompatible();
      }
    }
    if (supportsCheckpoints) return;
    const serving = yield* api.makeSystemSpec();
    if (Object.keys(serving.aggregates).length > 0) {
      return yield* incompatible();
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
