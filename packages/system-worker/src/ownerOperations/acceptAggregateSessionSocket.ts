import type { IOwnerRelease } from '@zerospin/core/system/ownerReleaseDeployment';
import * as Effect from 'effect/Effect';
import * as Option from 'effect/Option';
import * as Schema from 'effect/Schema';

import { SessionAdmissionSchema } from '../SystemRepo/sessionWebSocketTickets/SessionAdmissionSchema.js';

import { getLocalAggregateActorVersionRepo } from './releaseRepoNamespaces.js';

export const AGGREGATE_SESSION_SOCKET_PATH = '/ws-aggregate-session-commands';
export const SESSION_SOCKET_SYSTEM_ID_HEADER = 'x-zerospin-system-id';

const decodeAdmission = Schema.decodeUnknownOption(
  Schema.fromJsonString(SessionAdmissionSchema),
);

/** Accept only the private upgrade forwarded by SystemRepo after ticket consumption. */
export async function acceptAggregateSessionSocket(
  request: Request,
  systemId: string,
  release?: Extract<IOwnerRelease, { aggregateName: string }>,
): Promise<Response> {
  const url = new URL(request.url);
  if (
    request.method !== 'GET' ||
    url.pathname !== AGGREGATE_SESSION_SOCKET_PATH ||
    url.search !== '' ||
    request.headers.get('upgrade') !== 'websocket'
  ) {
    return new Response(null, { status: 404 });
  }
  if (request.headers.get(SESSION_SOCKET_SYSTEM_ID_HEADER) !== systemId) {
    return new Response(null, { status: 409 });
  }
  const decoded = decodeAdmission(request.headers.get('x-zerospin-admission'), {
    onExcessProperty: 'error',
  });
  if (Option.isNone(decoded) || decoded.value.kind !== 'aggregateActor') {
    return new Response(null, { status: 401 });
  }
  const {
    aggregateId,
    aggregateName,
    aggregateVersion,
    aggregateSessionLock,
    claims,
  } = decoded.value;
  if (
    release !== undefined &&
    (aggregateName !== release.aggregateName ||
      aggregateVersion !== release.aggregateVersion)
  ) {
    return new Response(null, { status: 409 });
  }
  const { actorName, actorVersion } = aggregateSessionLock.origin;
  const repo = Effect.runSync(
    getLocalAggregateActorVersionRepo({
      key: {
        systemId,
        aggregateId,
        aggregateName,
        aggregateVersion,
        actorName,
        actorVersion,
        identity: claims.identity,
      },
    }),
  );
  const upgrade = new Request(request);
  upgrade.headers.delete(SESSION_SOCKET_SYSTEM_ID_HEADER);
  upgrade.headers.delete('x-zerospin-owner-release');
  return repo.fetch(upgrade);
}
