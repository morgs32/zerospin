import { VersionFromStringSchema } from '@zerospin/core/declaration/VersionSchema';
import { getOwnerReleaseBindingName } from '@zerospin/core/system/ownerReleaseDeployment';
import { env } from 'cloudflare:workers';
import * as Schema from 'effect/Schema';

import { getInstanceSystemId } from './workerConfiguration/getInstanceSystemId.js';

export async function handleActorGet(request: Request, url: URL) {
  if (request.method !== 'GET') {
    return new Response(null, { status: 405, headers: { Allow: 'GET' } });
  }
  let segments: string[];
  try {
    segments = url.pathname
      .slice('/zerospin/actor/'.length)
      .split('/')
      .map(decodeURIComponent);
  } catch {
    return new Response(null, { status: 400 });
  }
  const [
    aggregateName,
    aggregateVersion,
    aggregateId,
    actorName,
    actorVersion,
    ...path
  ] = segments;
  const decoded = Schema.decodeUnknownOption(
    Schema.Struct({
      aggregateName: Schema.NonEmptyString,
      aggregateVersion: VersionFromStringSchema,
      aggregateId: Schema.NonEmptyString,
      actorName: Schema.NonEmptyString,
      actorVersion: VersionFromStringSchema,
    }),
  )({ aggregateName, aggregateVersion, aggregateId, actorName, actorVersion });
  if (decoded._tag === 'None' || !path.length) {
    return new Response(null, { status: 404 });
  }

  const routeUrl = new URL(url);
  routeUrl.pathname = '/' + path.map(encodeURIComponent).join('/');
  const systemId = getInstanceSystemId();
  const aggregate = env[getOwnerReleaseBindingName(decoded.value)];
  if (!aggregate) return new Response(null, { status: 404 });

  const repo = await aggregate.getAggregateVersionRepo({
    systemId,
    aggregateName: decoded.value.aggregateName,
    aggregateVersion: decoded.value.aggregateVersion,
    aggregateId: decoded.value.aggregateId,
  });
  const result = await repo.resolveActorGet(
    {
      actorName: decoded.value.actorName,
      actorVersion: decoded.value.actorVersion,
      routeUrl: routeUrl.href,
    },
    request,
  );
  if (!result) return new Response(null, { status: 404 });
  if (result instanceof Response) return result;

  const service = env[getOwnerReleaseBindingName(result)];
  if (!service) throw new Error('Missing Media Library release binding');
  return service.serveMediaFile(systemId, result);
}
