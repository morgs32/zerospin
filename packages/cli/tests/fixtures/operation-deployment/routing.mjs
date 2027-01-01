import { WorkerEntrypoint } from 'cloudflare:workers';

export class Routing extends WorkerEntrypoint {
  owner(address) {
    const entry = this.ctx.props.releases.find(({ release }) =>
      'serviceName' in release
        ? release.serviceName === address.serviceName &&
          release.serviceVersion === address.serviceVersion
        : release.aggregateName === address.aggregateName &&
          release.aggregateVersion === address.aggregateVersion,
    );
    if (!entry) throw new Error('Release is outside this Instance');
    return this.env[entry.name];
  }

  fetch(request) {
    const release = JSON.parse(request.headers.get('x-zerospin-owner-release'));
    return this.owner(release).fetch(request);
  }

  async validateAggregateAdmission(systemId, command) {
    using reply = await this.owner(command).validateAggregateAdmission(
      systemId,
      command,
    );
    return { result: reply.result, telemetry: reply.telemetry };
  }

  async validateServiceAdmission(systemId, command) {
    using reply = await this.owner(command).validateServiceAdmission(
      systemId,
      command,
    );
    return { result: reply.result, telemetry: reply.telemetry };
  }

  async readServiceApi(key, method, input, freshness) {
    using reply = await this.owner(key).readServiceApi(
      key,
      method,
      input,
      freshness,
    );
    return reply._tag === 'Success'
      ? { _tag: 'Success', success: reply.success }
      : { _tag: 'Failure', failure: reply.failure };
  }
}

// Forward the operations used by this fixture's hosted Instance and releases.
// Keep RPC dispositions in this isolate, as the platform router does.
for (const method of [
  'awaitAggregateStartup',
  'awaitServiceStartup',
  'catchupAggregateCommands',
  'catchupServiceCommands',
  'deliverAggregateCommands',
  'deliverServiceCommands',
  'enqueueServiceInvocation',
  'getAggregateEvaluatedCommand',
  'getAggregateEvaluatedCommandPage',
  'getServiceEvaluatedCommand',
  'getServiceEvaluatedCommandPage',
  'inspectPendingAggregateInvocations',
  'inspectPendingServiceInvocations',
  'inspectServiceInvocation',
  'inspectServicePinnedReads',
  'preflightAggregateVersionArchive',
  'preflightAggregateVersionChain',
  'preflightAggregateVersionRepo',
  'preflightServiceVersionArchive',
  'preflightServiceVersionChain',
  'preflightServiceVersionRepo',
  'readAggregateEvaluatedCommand',
  'readServiceEvaluatedCommand',
  'replayAggregateCommands',
  'replayServiceCommands',
]) {
  Routing.prototype[method] = async function (key, ...args) {
    using reply = await this.owner(key)[method](key, ...args);
    return { result: reply.result, telemetry: reply.telemetry };
  };
}
