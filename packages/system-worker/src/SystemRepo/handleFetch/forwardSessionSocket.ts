import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';

import { aggregateActorChainNameUtils } from '../../AggregateActorChain/aggregateActorChainName.js';
import { serviceActorChainNameUtils } from '../../ServiceActorChain/serviceActorChainName.js';
import type { ISessionAdmission } from '../sessionWebSocketTickets/SessionAdmissionSchema.js';

/** Headers carry bytes; escape UTF-16 code units so every verified claim survives the upgrade. */
function encodeAdmissionHeader(claims: Readonly<Record<string, unknown>>) {
  return JSON.stringify(claims).replace(
    /[^\x20-\x7e]/g,
    char => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'),
  );
}

/*
 * SystemRepo has spent the ticket. The Actor Chain must receive
 * only the identity and selection authorized at issuance.
 *
 * 1. Strip the original query and untrusted Zerospin headers.
 * 2. Resolve the exact Actor Chain from the stored admission.
 * 3. Forward the upgrade outside the ticket transaction.
 */
export const forwardSessionSocket = Effect.fn(
  'SystemRepo.forwardSessionSocket',
)(function* (props: {
  request: Request;
  systemId: string;
  admission: ISessionAdmission;
}) {
  const { admission, systemId, request: inputRequest } = props;

  // 1 — Neither the spent ticket nor caller-supplied identity should reach the Chain.
  const url = new URL(inputRequest.url);
  url.search = '';
  const request = new Request(url, inputRequest);
  for (const name of Array.from(request.headers.keys())) {
    if (name.toLowerCase().startsWith('x-zerospin-')) {
      request.headers.delete(name);
    }
  }

  // 2 — The full verified identity selects one Chain across releases.
  request.headers.set('x-zerospin-admission', encodeAdmissionHeader(admission));
  const identity = admission.claims.identity;
  const chain =
    admission.kind === 'serviceActor'
      ? env.SERVICE_ACTOR_CHAIN.getByName(
          yield* serviceActorChainNameUtils.makeName({
            systemId,
            serviceName: admission.serviceName,
            actorName: admission.serviceSessionLock.actorName,
            identity,
          }),
        )
      : env.AGGREGATE_ACTOR_CHAIN.getByName(
          yield* aggregateActorChainNameUtils.makeName({
            systemId,
            aggregateName: admission.aggregateName,
            aggregateId: admission.aggregateId,
            actorName: admission.aggregateSessionLock.origin.actorName,
            identity,
          }),
        );

  // 3 — Even an upgrade failure requires a fresh ticket for the next attempt.
  return yield* Effect.promise(() => chain.fetch(request)).pipe(
    Effect.catchCause(() =>
      Effect.succeed(
        Response.json(
          { message: 'Failed to forward WebSocket connection' },
          { status: 500 },
        ),
      ),
    ),
  );
});
