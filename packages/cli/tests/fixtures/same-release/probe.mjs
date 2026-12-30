import { DurableObject, WorkerEntrypoint } from 'cloudflare:workers';

const success = value => ({
  result: { _tag: 'Success', success: value },
  telemetry: { spans: [], logs: [], links: [] },
});

export class HostedReleaseRegistration extends WorkerEntrypoint {
  getInstanceSystemId() {
    return this.ctx.props.systemId;
  }

  registerRepo(registration, versionId) {
    return this.env.SYSTEM_REPO.getByName('system').registerRepo({
      registration,
      versionId,
    });
  }
}

export class SystemRepo extends DurableObject {
  registerRepo(input) {
    this.ctx.storage.kv.put(input.registration.repoName, input);
    return success();
  }

  getRegistration(name) {
    return this.ctx.storage.kv.get(name);
  }
}

export class ServiceChain extends DurableObject {
  readReplayPage(page) {
    this.ctx.storage.kv.put('page', page);
    return success({ rows: [], lastIndex: 0 });
  }

  getPageRequest() {
    return this.ctx.storage.kv.get('page');
  }
}
export class AggregateChain extends DurableObject {}
export class AggregateActorChain extends DurableObject {}
export class ServiceActorChain extends DurableObject {}
