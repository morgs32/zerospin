import { AggregateSessionLockSchema } from '@zerospin/core/aggregateSession/AggregateSessionLockSchema';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { authenticateAggregate } from './AggregateApi/authenticate/authenticateAggregate/authenticateAggregate.js';
import { getAggregateVersionRepo } from './AggregateVersionRepo/getAggregateVersionRepo.js';
import { callActorRelease } from './ownerOperations/callActorRelease.js';
import { getServiceVersionRepo } from './ServiceVersionRepo/getServiceVersionRepo.js';
import { runWorkerPromise } from './workerConfiguration/workerConfiguration.js';

const requestSchema = Schema.Struct({
  credentials: Schema.Unknown,
  aggregateSessionLock: AggregateSessionLockSchema,
});
const unavailable = (status: number) =>
  new Response(null, { status, headers: { 'Cache-Control': 'no-store' } });

// First-party HTTP hosts supply the opening viewer's credentials and their
// session definition. The public URL itself carries only the release and resource address.
export async function handleActorGet(request: Request, url: URL) {
  if (request.method !== 'POST') return unavailable(405);
  if (
    request.headers.get('X-Zerospin-Publishable-Key') !==
    env.ZEROSPIN_PUBLISHABLE_KEY
  ) {
    return unavailable(401);
  }
  const [system, aggregate, version, instance, actor, actorVersion, ...route] =
    url.pathname.slice('/zerospin/actor/'.length).split('/');
  if (
    system !== encodeURIComponent(env.ZEROSPIN_SYSTEM_NAME ?? '') ||
    !aggregate ||
    !instance ||
    !actor ||
    !version ||
    !actorVersion ||
    !route.length
  ) {
    return unavailable(404);
  }
  if (!/^[1-9]\d*$/.test(version) || !/^[1-9]\d*$/.test(actorVersion)) {
    return unavailable(404);
  }
  let decoded: string[];
  let input: typeof requestSchema.Type;
  try {
    decoded = [aggregate, actor, instance, ...route].map(decodeURIComponent);
    input = Schema.decodeUnknownSync(requestSchema)(await request.json(), {
      onExcessProperty: 'error',
    });
  } catch {
    return unavailable(400);
  }
  const address = {
    aggregateName: decoded[0]!,
    aggregateVersion: Number(version),
    actorName: decoded[1]!,
    actorVersion: Number(actorVersion),
  };
  const aggregateId = decoded[2]!;
  const lock = input.aggregateSessionLock;
  if (
    lock.origin.kind !== 'actor' ||
    lock.origin.actorName !== address.actorName ||
    lock.origin.actorVersion !== address.actorVersion
  ) {
    return unavailable(404);
  }
  const props = {
    ...address,
    request: { aggregateId, credentials: input.credentials },
  };
  const authenticated = await runWorkerPromise(
    callActorRelease({
      release: address,
      local: authenticateAggregate(props),
      remote: (worker, systemId) =>
        worker.authenticateAggregateActor(systemId, props),
    }).pipe(Effect.option),
  );
  if (authenticated._tag === 'None') return unavailable(401);
  const claims = authenticated.value;
  if (claims.aggregateId !== aggregateId) return unavailable(404);
  const systemId = env.ZEROSPIN_SYSTEM_ID;
  const repo = await runWorkerPromise(
    getAggregateVersionRepo({
      key: {
        systemId,
        aggregateName: address.aggregateName,
        aggregateVersion: address.aggregateVersion,
        aggregateId,
      },
    }),
  );
  const authorized = await repo.authorizeAggregateSession({
    claims,
    sessionName: lock.sessionName,
    aggregateSessionLock: lock,
  });
  if (authorized.result._tag === 'Failure') return unavailable(404);
  const result = await repo.handleActorGet({
    actorName: address.actorName,
    actorVersion: address.actorVersion,
    claims,
    pathname: '/' + route.join('/'),
  });
  if (result instanceof Response) return result;
  const library = await runWorkerPromise(
    getServiceVersionRepo({
      key: {
        systemId,
        serviceName: result.serviceName,
        serviceVersion: result.serviceVersion,
      },
    }),
  );
  const response = await library.serveMediaFile(result.assetId);
  const headers = new Headers(response.headers);
  headers.set('Cache-Control', response.ok ? result.cacheControl : 'no-store');
  headers.append('Vary', 'Cookie');
  return new Response(response.body, { status: response.status, headers });
}

// Only an application backend with the System secret may store unattached
// bytes. The service generates the object key so clients cannot replace files.
export async function putMediaFile(request: Request, url: URL) {
  if (request.method !== 'PUT') return unavailable(405);
  if (
    !env.ZEROSPIN_SECRET_KEY ||
    request.headers.get('Authorization') !== 'Bearer ' + env.ZEROSPIN_SECRET_KEY
  ) {
    return unavailable(401);
  }
  const [name, version, ...rest] = url.pathname
    .slice('/zerospin/media-upload/'.length)
    .split('/');
  if (!name || !version || !/^[1-9]\d*$/.test(version) || rest.length) {
    return unavailable(404);
  }
  const repo = await runWorkerPromise(
    getServiceVersionRepo({
      key: {
        systemId: env.ZEROSPIN_SYSTEM_ID,
        serviceName: decodeURIComponent(name),
        serviceVersion: Number(version),
      },
    }),
  );
  const objectKey = crypto.randomUUID();
  const written = await repo.putMediaFile(
    objectKey,
    await request.arrayBuffer(),
    request.headers.get('Content-Type') ?? 'application/octet-stream',
  );
  if (!written.ok) return written;
  return Response.json(
    { objectKey },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}
