import type { IActorHttpRoute } from '@zerospin/core/actorHttp/captureActorHttp';
import { makeContractReadDb } from '@zerospin/core/contracts/make/makeContractReadDb';
import type { IDb } from '@zerospin/core/drizzle/types';
import { requireAuthoredWorkerConfig } from '@zerospin/system-worker/workerConfiguration/workerConfiguration';
import { env } from 'cloudflare:workers';

import type { AggregateVersionRepo } from '../AggregateVersionRepo.js';

/** Match the Actor route and run its policy against this Aggregate's committed rows. */
export async function handleActorHttp(props: {
  db: IDb;
  key: AggregateVersionRepo['key'];
  route: IActorHttpRoute;
  request: Request;
}) {
  const { db, key, route, request } = props;
  const release =
    requireAuthoredWorkerConfig().system.aggregates[key.aggregateName]
      ?.releases[key.aggregateVersion];
  const actor = release?.actors[route.actorName];
  if (!actor?.http || actor.version !== route.actorVersion) {
    return new Response(null, { status: 404 });
  }
  const match = actor.http.match(request.method, route.routeUrl);
  if (!match) return new Response(null, { status: 404 });
  return match.data({
    params: match.params,
    request,
    env,
    db: makeContractReadDb({ db, models: actor.http.models }),
  });
}
