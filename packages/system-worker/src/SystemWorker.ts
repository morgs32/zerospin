/* eslint-disable perfectionist/sort-exports */
import { VERIFY_OWNER_RELEASE_BINDING_PATH } from '@zerospin/core/system/ownerReleaseDeployment';
import { newWebSocketRpcSession, newWorkersRpcResponse } from 'capnweb';
import { env, WorkerEntrypoint } from 'cloudflare:workers';
import * as Layer from 'effect/Layer';

import { BootstrapGatewayApi, GatewayApi } from './GatewayApi/GatewayApi.js';
import { GatewayRequest } from './GatewayApi/GatewayRequest.js';
import { verifyOwnerReleaseBinding } from './verifyOwnerReleaseBinding.js';

if (!env.ZEROSPIN_SECRET_KEY || !env.ZEROSPIN_PUBLISHABLE_KEY) {
  throw new Error(
    'SystemWorker requires non-empty ZEROSPIN_SECRET_KEY and ZEROSPIN_PUBLISHABLE_KEY',
  );
}

export { InstanceRouter } from './InstanceRouter.js';
export { AggregateActorChain } from './AggregateActorChain/AggregateActorChain.js';
export { AggregateActorExposedArchive } from './AggregateActorVersionArchive/AggregateActorExposedArchive.js';
export { AggregateActorCommandArchive } from './AggregateActorCommandArchive/AggregateActorCommandArchive.js';
export { ServiceActorChain } from './ServiceActorChain/ServiceActorChain.js';
export { ServiceActorExposedArchive } from './ServiceActorVersionArchive/ServiceActorExposedArchive.js';
export { ServiceActorCommandArchive } from './ServiceActorCommandArchive/ServiceActorCommandArchive.js';
export { AggregateChain } from './AggregateChain/AggregateChain.js';
export { ServiceChain } from './ServiceChain/ServiceChain.js';
export { SystemRepo } from './SystemRepo/SystemRepo.js';
export { SYSTEM_WORKER_STORAGE_LAYOUT } from '@zerospin/core/system/ownerReleaseDeployment';
export { configureServingSystemSpec } from './workerConfiguration/workerConfiguration.js';

function serveGateway(
  request: Request,
  Gateway: typeof GatewayApi | typeof BootstrapGatewayApi,
) {
  if (
    request.method !== 'POST' &&
    request.headers.get('Upgrade')?.toLowerCase() === 'websocket'
  ) {
    const { 0: server, 1: client } = new WebSocketPair();
    const disconnected = new AbortController();
    server.accept();
    newWebSocketRpcSession(
      server,
      new Gateway(
        Layer.succeed(GatewayRequest, { signal: disconnected.signal }),
      ),
    ).onRpcBroken(() => disconnected.abort());
    return new Response(null, { status: 101, webSocket: client });
  }
  return newWorkersRpcResponse(
    request,
    new Gateway(Layer.succeed(GatewayRequest, { signal: request.signal })),
  );
}

// oxlint-disable-next-line import/no-default-export -- Cloudflare Worker entrypoints are default exports.
export default class SystemWorker extends WorkerEntrypoint {
  override async fetch(request: Request): Promise<Response> {
    const versionHeader = 'X-Zerospin-Worker-Version';
    const versionId = env.ZEROSPIN_VERSION_METADATA?.id;
    if (!versionId) throw new Error('SystemWorker requires version metadata');
    const url = new URL(request.url);
    if (env.ZEROSPIN_DEPLOYMENT_BOOTSTRAP === true) {
      const response = await serveGateway(request, BootstrapGatewayApi);
      response.headers.set(versionHeader, versionId);
      return response;
    }
    const isSessionSocket =
      url.pathname === '/ws-aggregate-session-commands' ||
      url.pathname === '/ws-service-session-commands';

    if (isSessionSocket) {
      if (request.headers.get('Upgrade') !== 'websocket') {
        return Response.json(
          { message: 'Expected WebSocket upgrade' },
          { status: 426 },
        );
      }
      const tickets = url.searchParams.getAll('ticket');
      if (
        url.searchParams.size !== 1 ||
        tickets.length !== 1 ||
        tickets[0] === undefined ||
        !/^[A-Za-z0-9_-]{43}$/.test(tickets[0])
      ) {
        return Response.json(
          { message: 'Missing or invalid WebSocket parameters' },
          { status: 400 },
        );
      }
    }

    if (isSessionSocket) {
      return env.SYSTEM_REPO.getByName('system').fetch(request);
    }
    const response =
      url.pathname === VERIFY_OWNER_RELEASE_BINDING_PATH
        ? await verifyOwnerReleaseBinding(request)
        : await serveGateway(request, GatewayApi);
    response.headers.set(versionHeader, versionId);
    return response;
  }
}
