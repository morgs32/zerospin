import type { IOwnerRelease } from '@zerospin/core/system/ownerReleaseDeployment';
import * as Effect from 'effect/Effect';
import * as Option from 'effect/Option';
import * as Schema from 'effect/Schema';

import { SessionAdmissionSchema } from '../SystemRepo/sessionWebSocketTickets/SessionAdmissionSchema.js';

import { SESSION_SOCKET_SYSTEM_ID_HEADER } from './acceptAggregateSessionSocket.js';
import { getLocalServiceActorVersionRepo } from './releaseRepoNamespaces.js';

export const SERVICE_SESSION_SOCKET_PATH = '/ws-service-session-commands';

const decodeAdmission = Schema.decodeUnknownOption(
  Schema.fromJsonString(SessionAdmissionSchema),
);

/** Accept only the private upgrade forwarded by SystemRepo after ticket consumption. */
export async function acceptServiceSessionSocket(
  request: Request,
  systemId: string,
  release?: Extract<IOwnerRelease, { serviceName: string }>,
): Promise<Response> {
  const url = new URL(request.url);
  if (
    request.method !== 'GET' ||
    url.pathname !== SERVICE_SESSION_SOCKET_PATH ||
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
  if (Option.isNone(decoded) || decoded.value.kind !== 'serviceActor') {
    return new Response(null, { status: 401 });
  }
  const { serviceName, serviceVersion, serviceSessionLock, claims } =
    decoded.value;
  if (
    release !== undefined &&
    (serviceName !== release.serviceName ||
      serviceVersion !== release.serviceVersion)
  ) {
    return new Response(null, { status: 409 });
  }
  const { actorName, actorVersion } = serviceSessionLock;
  const repo = Effect.runSync(
    getLocalServiceActorVersionRepo({
      key: {
        systemId,
        serviceName,
        serviceVersion,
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
