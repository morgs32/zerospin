import { hashSystemSpec } from '@zerospin/core/system/hashSystemSpec';
import {
  getOwnerReleaseBindingName,
  matchesReviewedCatalog,
  SYSTEM_WORKER_STORAGE_LAYOUT,
  systemWorkerStorageLayoutMismatch,
} from '@zerospin/core/system/ownerReleaseDeployment';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import { isEqual } from 'es-toolkit';

import type {
  ICandidateDeployment,
  IWranglerDeploymentWorkspace,
} from './deploymentTypes.js';
import {
  listOwnerReleasePins,
  openCandidateSystemApi,
} from './openCandidateSystemApi.js';
import { readWorkerVersionBindings } from './readWorkerVersionBindings.js';
import { requireNamespace } from './requireNamespace.js';
import { requireOwnerReleaseBinding } from './requireOwnerReleaseBinding.js';
import type { ISystemPreparation } from './systemTrafficRecord.js';
import { verifySubscriptionCatalog } from './verifySubscriptionCatalog.js';

export const verifySystemWorkerCandidate = Effect.fn(
  'verifySystemWorkerCandidate',
)(function* (props: {
  workspace: IWranglerDeploymentWorkspace;
  candidate: Pick<ICandidateDeployment, 'workerName' | 'versionId'>;
  preparation: ISystemPreparation;
}) {
  const { workspace, candidate, preparation } = props;
  const { reviewed, ownerReleases: ownerPins, namespaces } = preparation;
  const candidateBindings = yield* readWorkerVersionBindings(
    workspace,
    candidate.versionId,
  );
  for (const { release } of ownerPins) {
    yield* requireOwnerReleaseBinding({
      bindings: candidateBindings,
      systemWorkerName: candidate.workerName,
      release,
    });
  }
  yield* Effect.forEach(
    namespaces,
    namespace =>
      requireNamespace(candidateBindings, namespace, candidate.workerName),
    { discard: true },
  );
  const { systemApi, url, readOwnerReleaseBinding } =
    yield* openCandidateSystemApi(workspace, candidate);
  const preflight = yield* systemApi.preflightDeployment({
    systemSpec: workspace.project.systemSpec,
  });
  if (preflight.versionId !== candidate.versionId || preflight.bootstrap) {
    return yield* makeZerospinError({
      code: 'zerospin-deployment-changed',
      message:
        'The promoted SystemWorker did not answer as version ' +
        candidate.versionId +
        '.',
    });
  }
  if (preflight.storageLayout !== SYSTEM_WORKER_STORAGE_LAYOUT) {
    return yield* systemWorkerStorageLayoutMismatch(
      `SystemWorker version ${candidate.versionId}`,
      preflight.storageLayout,
    );
  }
  yield* verifySubscriptionCatalog(preflight);
  if (!matchesReviewedCatalog({ ...preflight, reviewed })) {
    return yield* makeZerospinError({
      code: 'zerospin-deployment-changed',
      message:
        'The promoted SystemWorker reported a different System identity, current SystemSpec or accepted owner pins.',
    });
  }
  const servingSpec = yield* systemApi.makeSystemSpec();
  const compiledPins = yield* listOwnerReleasePins(
    workspace,
    url,
    candidate.versionId,
  );
  if (
    servingSpec.hash !== workspace.project.systemSpec.hash ||
    hashSystemSpec(servingSpec) !== servingSpec.hash ||
    !isEqual(compiledPins, ownerPins)
  ) {
    return yield* makeZerospinError({
      code: 'zerospin-deployment-system-spec-mismatch',
      message:
        'The promoted SystemWorker did not load the compiled SystemSpec and owner release pins.',
    });
  }
  for (const expected of ownerPins) {
    const actual = yield* readOwnerReleaseBinding(expected.release);
    if (
      actual.versionId !== expected.versionId ||
      actual.specHash !== expected.specHash
    ) {
      return yield* makeZerospinError({
        code: 'zerospin-owner-release-binding-changed',
        message:
          'The promoted SystemWorker binds a different executable for ' +
          getOwnerReleaseBindingName(expected.release) +
          '.',
      });
    }
  }
  return systemApi;
});
