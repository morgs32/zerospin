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
  const [aggregateName, aggregateVersion, actorName, actorVersion, ...path] =
    segments;
  const decoded = Schema.decodeUnknownOption(
    Schema.Struct({
      aggregateName: Schema.NonEmptyString,
      aggregateVersion: VersionFromStringSchema,
      actorName: Schema.NonEmptyString,
      actorVersion: VersionFromStringSchema,
    }),
  )({ aggregateName, aggregateVersion, actorName, actorVersion });
  if (decoded._tag === 'None' || !path.length) {
    return new Response(null, { status: 404 });
  }

  const routeUrl = new URL(url);
  routeUrl.pathname = '/' + path.map(encodeURIComponent).join('/');
  const address = { ...decoded.value, routeUrl: routeUrl.href };
  const systemId = getInstanceSystemId();
  const aggregate = env[getOwnerReleaseBindingName(address)];
  const file = await aggregate?.resolveActorGetFile(systemId, address);
  if (!file) return new Response(null, { status: 404 });

  const service = env[getOwnerReleaseBindingName(file)];
  if (!service) throw new Error('Missing Media Library release binding');
  return service.serveMediaFile(systemId, file);
}
