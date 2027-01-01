import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';

import {
  acceptAggregateSessionSocket,
  SESSION_SOCKET_SYSTEM_ID_HEADER,
} from '../../ownerOperations/acceptAggregateSessionSocket.js';
import { acceptServiceSessionSocket } from '../../ownerOperations/acceptServiceSessionSocket.js';
import { ownerReleaseFetch } from '../../ownerOperations/ownerReleaseFetch.js';
import type { ISessionAdmission } from '../sessionWebSocketTickets/SessionAdmissionSchema.js';

/** Headers carry bytes; escape UTF-16 code units so every verified claim survives the upgrade. */
function encodeAdmissionHeader(claims: Readonly<Record<string, unknown>>) {
  return JSON.stringify(claims).replace(
    /[^\x20-\x7e]/g,
    char => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'),
  );
}

/** Forward a spent ticket's admission over the private owner release binding. */
export const forwardSessionSocket = Effect.fn(
  'SystemRepo.forwardSessionSocket',
)(function* (props: {
  request: Request;
  systemId: string;
  admission: ISessionAdmission;
}) {
  const { admission, systemId, request: inputRequest } = props;

  // Neither the spent ticket nor caller-supplied identity should reach its socket owner.
  const url = new URL(inputRequest.url);
  url.search = '';
  const request = new Request(url, inputRequest);
  for (const name of Array.from(request.headers.keys())) {
    if (name.toLowerCase().startsWith('x-zerospin-')) {
      request.headers.delete(name);
    }
  }

  request.headers.set('x-zerospin-admission', encodeAdmissionHeader(admission));
  request.headers.set(SESSION_SOCKET_SYSTEM_ID_HEADER, systemId);
  const releaseWorker = ownerReleaseFetch(env, admission, request.headers);
  if (admission.kind === 'serviceActor') {
    if (releaseWorker === undefined && env.SERVICE_ACTOR_VERSION_REPO) {
      // Development co-locates the authored release and its Repo namespace.
      return yield* forwardUpgrade(() =>
        acceptServiceSessionSocket(request, systemId),
      );
    }
    if (!releaseWorker) {
      return Response.json(
        { message: 'Service release is unavailable' },
        { status: 503 },
      );
    }
    return yield* forwardUpgrade(() => releaseWorker.fetch(request));
  }

  if (releaseWorker === undefined && env.AGGREGATE_ACTOR_VERSION_REPO) {
    // Development co-locates the authored release and its Repo namespace.
    return yield* forwardUpgrade(() =>
      acceptAggregateSessionSocket(request, systemId),
    );
  }
  if (!releaseWorker) {
    return Response.json(
      { message: 'Aggregate release is unavailable' },
      { status: 503 },
    );
  }
  return yield* forwardUpgrade(() => releaseWorker.fetch(request));
});

function forwardUpgrade(send: () => Promise<Response>) {
  // Even an upgrade failure requires a fresh ticket for the next attempt.
  return Effect.promise(send).pipe(
    Effect.catchCause(() =>
      Effect.succeed(
        Response.json(
          { message: 'Failed to forward WebSocket connection' },
          { status: 500 },
        ),
      ),
    ),
  );
}
