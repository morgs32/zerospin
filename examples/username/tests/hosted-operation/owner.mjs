import { env } from 'cloudflare:workers';

import { ServiceVersionRepo as Repo } from './release.mjs';

export {
  // oxlint-disable-next-line import/no-default-export -- Keep the exact CLI-built release as the default entrypoint.
  default,
  ServiceActorVersionRepo,
  ServiceVersionArchive,
  ServiceVersionChain,
} from './release.mjs';

export class ServiceVersionRepo extends Repo {
  #activation = crypto.randomUUID();

  activation() {
    return this.#activation;
  }

  restart() {
    this.ctx.abort();
  }

  async runRecovery() {
    await this.alarm();
  }

  async readReleaseApi(method, input) {
    const methodName = typeof method === 'string' ? method : method.method;
    if (methodName === 'findUsername') {
      const { serviceVersion } = env.ZEROSPIN_OWNER_RELEASE;
      await env.PINNED_PROVIDER.put(
        'username-read/' + crypto.randomUUID(),
        JSON.stringify({ serviceVersion, input }),
      );
    }
    return super.readReleaseApi(method, input);
  }
}
