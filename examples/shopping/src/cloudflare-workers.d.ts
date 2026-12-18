import '../../../packages/system-worker/env-types';
import '../../../packages/system-worker/worker-configuration';

declare global {
  namespace Cloudflare {
    interface Env {
      CLERK_JWT_KEY?: string;
      CLERK_AUTHORIZED_PARTIES?: string;
      ZEROSPIN_ENVIRONMENT: 'dev' | 'production';
    }
  }
}
