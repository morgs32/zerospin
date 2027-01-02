import type { IOwnerRelease } from '@zerospin/core/system/ownerReleaseDeployment';
import type { IRepoRegistration } from '@zerospin/core/system/types';
import type { IReleaseUseRegistration } from '@zerospin/system-worker/SystemRepo/releaseUse/releaseUse';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import { exports, WorkerEntrypoint } from 'cloudflare:workers';

import type { makeHostedSelectionPins } from './hostedSelectionPins.ts';

type IHostedSelectionScope = Pick<
  ReturnType<typeof makeHostedSelectionPins>[number],
  'release' | 'buildSha256' | 'installationId'
>;

const credential = 'selection-hosted-workerd';

export class HostedSelectionRegistration extends WorkerEntrypoint<
  Cloudflare.Env,
  IHostedSelectionScope
> {
  getInstanceSystemId() {
    return getInstanceSystemId();
  }

  registerRepo(registration: IRepoRegistration, versionId: string) {
    return exports.SystemRepo.getByName('system').registerHostedRepo(
      credential,
      this.ctx.props,
      registration,
      versionId,
    );
  }

  getAcceptedSystemSpec(versionId: string, subscriber?: IOwnerRelease) {
    return exports.SystemRepo.getByName('system').getHostedSystemSpec(
      credential,
      this.ctx.props,
      versionId,
      subscriber,
    );
  }

  registerReleaseUse(registration: IReleaseUseRegistration, versionId: string) {
    return exports.SystemRepo.getByName('system').registerReleaseUse(
      registration,
      { credential, scope: this.ctx.props, versionId },
    );
  }

  releaseReleaseUse(registration: IReleaseUseRegistration, versionId: string) {
    return exports.SystemRepo.getByName('system').releaseReleaseUse(
      registration,
      { credential, scope: this.ctx.props, versionId },
    );
  }
}
