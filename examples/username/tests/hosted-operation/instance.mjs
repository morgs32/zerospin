import { env, WorkerEntrypoint } from 'cloudflare:workers';

import InstanceWorker, { ServiceChain as Chain } from './instance-runtime.mjs';

export {
  AggregateChain,
  InstanceRouter,
  SystemRepo,
} from './instance-runtime.mjs';

export class ServiceChain extends Chain {
  async admitExternalContinuation(input) {
    const reply = await super.admitExternalContinuation(input);
    if (reply.result._tag !== 'Success') return reply;
    const controlKey = `continuation-control/${input.parentCommandId}/${input.operationIndex}`;
    const control = await env.PINNED_PROVIDER.get(controlKey);
    if (!control) return reply;
    const lost = (await control.text()) === 'lose';
    const attempt = JSON.stringify({ input, result: reply.result, lost });
    await env.PINNED_PROVIDER.put(
      'continuation/' + crypto.randomUUID(),
      attempt,
    );
    if (lost) {
      throw new Error('Fixture dropped the continuation acknowledgement');
    }
    return reply;
  }
}

// Accept native RPC through HTTP so the test process can drive fault controls
// while a production DO call is waiting.
// oxlint-disable-next-line import/no-default-export -- The local Worker uses the Instance's default entrypoint.
export default class extends InstanceWorker {
  async fetch(request) {
    if (new URL(request.url).pathname === '/__fixture/deployment') {
      return Response.json(await this.hostedDeployment(await request.json()));
    }
    return super.fetch(request);
  }
}

// The local provider binds immutable release properties, as in hosted placement.
export class Registration extends WorkerEntrypoint {
  getInstanceSystemId() {
    return this.env.INSTANCE.getInstanceSystemId();
  }

  registerRepo(registration, versionId) {
    return this.env.INSTANCE.registerHostedRepo(
      this.ctx.props,
      registration,
      versionId,
    );
  }

  registerReleaseUse(registration, versionId) {
    return this.env.INSTANCE.registerHostedReleaseUse(
      this.ctx.props,
      registration,
      versionId,
    );
  }

  releaseReleaseUse(registration, versionId) {
    return this.env.INSTANCE.releaseHostedReleaseUse(
      this.ctx.props,
      registration,
      versionId,
    );
  }

  getAcceptedSystemSpec(versionId, subscriber) {
    return this.env.INSTANCE.getHostedSystemSpec(
      this.ctx.props,
      versionId,
      subscriber,
    );
  }
}
