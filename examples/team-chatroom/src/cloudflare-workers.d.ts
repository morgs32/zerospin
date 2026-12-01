import type { IInstanceAggregateApiBinding } from '@zerospin/core/systemApi/IReleaseApiGatewayRpc';
declare global {
  namespace Cloudflare {
    interface Env {
      INSTANCE_ROUTER: IInstanceAggregateApiBinding;
    }
  }
}
