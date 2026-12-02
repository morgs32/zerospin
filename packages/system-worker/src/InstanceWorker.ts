import { SYSTEM_WORKER_STORAGE_LAYOUT } from '@zerospin/core/system/ownerReleaseDeployment';
import type { IRepoRegistration } from '@zerospin/core/system/types';

import type { IHostedReleaseScope } from './SystemRepo/hostedCatalog.js';
import SystemWorker, { configureServingSystemSpec } from './SystemWorker.js';
import { getInstanceSystemId } from './workerConfiguration/getInstanceSystemId.js';

export {
  InstanceRouter,
  AggregateChain,
  ServiceChain,
  SystemRepo,
} from './SystemWorker.js';

// oxlint-disable-next-line import/no-default-export -- Cloudflare Worker entrypoint.
export default class InstanceWorker extends SystemWorker {
  getInstanceSystemId() {
    return getInstanceSystemId();
  }

  registerHostedRepo(
    scope: IHostedReleaseScope,
    registration: IRepoRegistration,
    versionId: string,
  ) {
    const credential = this.env.ZEROSPIN_HOSTED_DEPLOYMENT_KEY;
    if (!credential) throw new Error('Missing hosted registration issuer');
    return this.env.SYSTEM_REPO.getByName('system').registerHostedRepo(
      credential,
      scope,
      registration,
      versionId,
    );
  }

  getHostedSystemSpec(scope: IHostedReleaseScope, versionId: string) {
    const credential = this.env.ZEROSPIN_HOSTED_DEPLOYMENT_KEY;
    if (!credential) throw new Error('Missing hosted registration issuer');
    return this.env.SYSTEM_REPO.getByName('system').getHostedSystemSpec(
      credential,
      scope,
      versionId,
    );
  }

  static storageLayout = SYSTEM_WORKER_STORAGE_LAYOUT;
  static configureServingSystemSpec = configureServingSystemSpec;
}
