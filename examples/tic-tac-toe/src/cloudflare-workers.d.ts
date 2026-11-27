import '../../../packages/system-worker/worker-configuration';

declare global {
  namespace Cloudflare {
    interface Env {
      EXAMPLE_VERIFICATION_JWK: string;
    }
  }
}
