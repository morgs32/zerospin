import type { IHostedAgentOperations } from '../projection/hostedAgentOperations.js';

import type { IOwnerReleaseWorkerBinding } from './ownerReleaseWorkerBindings.js';

interface IHostedInstanceRouting
  extends IOwnerReleaseWorkerBinding, IHostedAgentOperations {
  proveHostedBinding(challenge: string): Promise<string>;
}
declare global {
  namespace Cloudflare {
    interface Env {
      ZEROSPIN_HOSTED_INSTANCE_ROUTING?: IHostedInstanceRouting;
    }
  }
}
