import {
  SYSTEM_WORKER_STORAGE_LAYOUT,
  systemWorkerStorageLayoutMismatch,
} from '@zerospin/core/system/ownerReleaseDeployment';
import { makeZerospinError } from '@zerospin/error';
import { makeFn } from '@zerospin/logger';

import type { IWranglerDeploymentWorkspace } from './deploymentTypes.js';
import { readWorkerDeployment } from './readWorkerDeployment.js';
import {
  readSystemWorkerStorageLayoutBinding,
  readWorkerVersionBindings,
} from './readWorkerVersionBindings.js';
import { requireNamespace } from './requireNamespace.js';
import { requireOwnerReleaseBinding } from './requireOwnerReleaseBinding.js';
import { runWranglerCommand } from './runWranglerCommand.js';
import {
  matchesSystemTrafficIntent,
  type ISystemTrafficIntent,
  type systemTrafficRecord,
} from './systemTrafficRecord.js';

export const writeSystemWorkerTraffic = makeFn('writeSystemWorkerTraffic')(
  function* (
    workspace: IWranglerDeploymentWorkspace,
    record: ReturnType<typeof systemTrafficRecord>,
    intent: ISystemTrafficIntent,
  ) {
    if (intent.phase === 'promote') {
      const candidate = intent.versions[0];
      if (!candidate || !intent.preparation) {
        return yield* makeZerospinError(
          'zerospin-system-traffic-record-invalid',
        );
      }
      const bindings = yield* readWorkerVersionBindings(
        workspace,
        candidate.version_id,
      );
      const layout = readSystemWorkerStorageLayoutBinding(bindings);
      if (layout !== SYSTEM_WORKER_STORAGE_LAYOUT) {
        return yield* systemWorkerStorageLayoutMismatch(
          `Staged SystemWorker version ${candidate.version_id}`,
          layout,
        );
      }
      // A recovered promotion must retain the same Agent and owner storage as
      // the reviewed deployment before the candidate can handle a request.
      const systemWorkerName = workspace.project.generatedConfig.name;
      for (const namespace of intent.preparation.namespaces) {
        yield* requireNamespace(bindings, namespace, systemWorkerName);
      }
      for (const { release } of intent.preparation.ownerReleases) {
        yield* requireOwnerReleaseBinding({
          bindings,
          release,
          systemWorkerName,
        });
      }
    }
    yield* record.write(intent);
    const { records } = yield* runWranglerCommand(
      workspace,
      [
        'versions',
        'deploy',
        ...intent.versions.map(
          version => version.version_id + '@' + version.percentage + '%',
        ),
        '--yes',
        '--message',
        intent.message,
      ],
      { writesCloudflare: 'confirm-version' },
    );
    const reportedId = records.find(
      entry => entry['type'] === 'version-deploy',
    )?.['deployment_id'];
    const { deployment } = yield* readWorkerDeployment(workspace);
    if (
      !deployment ||
      !matchesSystemTrafficIntent(deployment, intent) ||
      (typeof reportedId === 'string' && deployment.id !== reportedId)
    ) {
      return yield* makeZerospinError({
        code: 'zerospin-system-traffic-write-pending',
        message:
          'Cloudflare did not confirm ' +
          intent.message +
          '. Recovery record: ' +
          record.file +
          '.',
      });
    }
    workspace.pendingCloudflareWrites.delete(workspace.configPath);
    return deployment;
  },
);
