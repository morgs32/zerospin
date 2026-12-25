import { getOwnerReleaseBindingName } from '@zerospin/core/system/ownerReleaseDeployment';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';

import { aggregateActorVersionChainNameUtils } from '../../AggregateActorVersionChain/aggregateActorVersionChainName.js';
import { aggregateProjectionIdentity } from '../../aggregateProjection/aggregateProjectionIdentity.js';
import { isLocalRelease } from '../../ownerOperations/bindReleaseRepoNamespace.js';
import { setOwnerReleaseHeader } from '../../ownerOperations/ownerReleaseFetch.js';
import { serviceActorVersionChainNameUtils } from '../../ServiceActorVersionChain/serviceActorVersionChainName.js';
import type { ISessionAdmission } from '../sessionWebSocketTickets/SessionAdmissionSchema.js';

/** Headers carry bytes; escape UTF-16 code units so every verified claim survives the upgrade. */
function encodeClaimsHeader(claims: Readonly<Record<string, unknown>>) {
  return JSON.stringify(claims).replace(
    /[^\x20-\x7e]/g,
    char => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'),
  );
}

/*
 * SystemRepo has spent the ticket. The Actor VersionChain must receive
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

  // 2 — The verified user selects the projection. Full claims bind private results.
  const headers = request.headers;
  headers.set('x-zerospin-producer', JSON.stringify(admission.nodeId));
  headers.set('x-zerospin-claims', encodeClaimsHeader(admission.claims));
  const service = admission.kind === 'serviceActor';
  const name = service
    ? yield* serviceActorVersionChainNameUtils.makeName({
        systemId,
        serviceName: admission.serviceName,
        serviceVersion: admission.serviceVersion,
        actorName: admission.serviceSessionLock.actorName,
        actorVersion: admission.serviceSessionLock.actorVersion,
        userId: admission.claims.identity.userId,
      })
    : yield* aggregateActorVersionChainNameUtils.makeName({
        systemId,
        aggregateId: admission.aggregateId,
        aggregateName: admission.aggregateName,
        aggregateVersion: admission.aggregateVersion,
        actorName: admission.aggregateSessionLock.origin.actorName,
        actorVersion: admission.aggregateSessionLock.origin.actorVersion,
        userId: aggregateProjectionIdentity(admission.claims),
      });
  if (service) {
    headers.set('x-zerospin-service-name', admission.serviceName);
    headers.set('x-zerospin-service-version', String(admission.serviceVersion));
    headers.set(
      'x-zerospin-session-name',
      admission.serviceSessionLock.sessionName,
    );
    headers.set(
      'x-zerospin-service-session-lock',
      JSON.stringify(admission.serviceSessionLock),
    );
  } else {
    headers.set(
      'x-zerospin-aggregate-session-lock',
      JSON.stringify(admission.aggregateSessionLock),
    );
  }

  // 3 — Even an upgrade failure requires a fresh ticket for the next attempt.
  return yield* Effect.promise(async () => {
    const binding = getOwnerReleaseBindingName(admission);
    const routed = env.ZEROSPIN_HOSTED_INSTANCE_ROUTING;
    const namespace = service
      ? 'SERVICE_ACTOR_VERSION_CHAIN'
      : 'AGGREGATE_ACTOR_VERSION_CHAIN';
    if (!routed && isLocalRelease(namespace, binding)) {
      return env[namespace].getByName(name).fetch(request);
    }
    const owner = routed ?? env[binding];
    if (!owner) throw new Error('Session owner unavailable');
    if (routed) setOwnerReleaseHeader(headers, admission);
    headers.set('x-zerospin-actor-chain', encodeURIComponent(name));
    const response = await owner.fetch(request);
    if (!(response instanceof Response)) {
      throw new Error('Session owner returned a non-Response result');
    }
    return response;
  }).pipe(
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
