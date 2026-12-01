import type { IActorGetRoute } from '@zerospin/core/actorHttp/captureActorHttp';
import { makeContractReadDb } from '@zerospin/core/contracts/make/makeContractReadDb';
import type { IDb } from '@zerospin/core/drizzle/types';
import { requireAuthoredWorkerConfig } from '@zerospin/system-worker/workerConfiguration/workerConfiguration';

import type { AggregateVersionRepo } from '../AggregateVersionRepo.js';

/** Match the Actor route and run its policy against this Aggregate's committed rows. */
export async function resolveActorGet(props: {
  db: IDb;
  key: AggregateVersionRepo['key'];
  route: IActorGetRoute;
  request: Request;
}) {
  const { db, key, route, request } = props;
  const release =
    requireAuthoredWorkerConfig().system.aggregates[key.aggregateName]
      ?.releases[key.aggregateVersion];
  const actor = release?.actors[route.actorName];
  if (!actor?.http || actor.version !== route.actorVersion) return;
  const match = actor.http.match(route.routeUrl);
  if (!match) return;
  return match.data({
    params: match.params,
    request,
    db: makeContractReadDb({ db, models: actor.http.models }),
  });
}
