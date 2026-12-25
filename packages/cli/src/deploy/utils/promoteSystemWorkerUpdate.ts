import { randomUUID } from 'node:crypto';

import { makeZerospinError } from '@zerospin/error';
import { makeFn } from '@zerospin/logger';

import type {
  ICandidateDeployment,
  IWranglerDeploymentWorkspace,
} from './deploymentTypes.js';
import { readWorkerDeployment } from './readWorkerDeployment.js';
import type {
  ISystemPreparation,
  systemTrafficRecord,
} from './systemTrafficRecord.js';
import { verifyServingSystem } from './verifyServingSystem.js';
import { writeSystemWorkerTraffic } from './writeSystemWorkerTraffic.js';

export const promoteSystemWorkerUpdate = makeFn('promoteSystemWorkerUpdate')(
  function* (props: {
    workspace: IWranglerDeploymentWorkspace;
    candidate: ICandidateDeployment;
    record: ReturnType<typeof systemTrafficRecord>;
    preparation: ISystemPreparation;
  }) {
    const { workspace, candidate, record, preparation } = props;
    const current = (yield* readWorkerDeployment(workspace)).deployment;
    if (
      current?.id !== candidate.stagedDeploymentId ||
      current.versions.length !== 2 ||
      !current.versions.some(
        version =>
          version.version_id === candidate.incumbentVersionId &&
          version.percentage === 100,
      ) ||
      !current.versions.some(
        version =>
          version.version_id === candidate.versionId &&
          version.percentage === 0,
      )
    ) {
      return yield* makeZerospinError({
        code: 'zerospin-deployment-changed',
        message:
          'Cloudflare no longer matches staged deployment ' +
          candidate.stagedDeploymentId +
          '.',
      });
    }

    // The incumbent can open an owner's first Chain while releases are staged.
    // Check its live catalog again while the candidate still has no traffic.
    yield* verifyServingSystem({
      workspace,
      deployment: current,
      priorTraffic: yield* record.read,
      reviewed: preparation.reviewed,
    });
    return yield* writeSystemWorkerTraffic(workspace, record, {
      phase: 'promote',
      preparation,
      priorDeploymentId: current.id,
      message: 'zerospin-promote-' + randomUUID(),
      versions: [{ version_id: candidate.versionId, percentage: 100 }],
    });
  },
);
