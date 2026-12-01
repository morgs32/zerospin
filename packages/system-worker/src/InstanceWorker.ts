import { SYSTEM_WORKER_STORAGE_LAYOUT } from '@zerospin/core/system/ownerReleaseDeployment';

import SystemWorker, { configureServingSystemSpec } from './SystemWorker.js';

export {
  InstanceRouter,
  AggregateChain,
  ServiceChain,
  SystemRepo,
} from './SystemWorker.js';

// oxlint-disable-next-line import/no-default-export -- Cloudflare Worker entrypoint.
export default class InstanceWorker extends SystemWorker {
  static storageLayout = SYSTEM_WORKER_STORAGE_LAYOUT;
  static configureServingSystemSpec = configureServingSystemSpec;
}
