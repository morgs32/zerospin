import type { IDb } from '@zerospin/core/drizzle/types';
import * as Effect from 'effect/Effect';
import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';

import { requireRegisteredSessionAccess } from '../../AggregateChain/requireSessionAccess.js';
import { AGGREGATE_SESSION_SOCKET_PATH } from '../../ownerOperations/acceptAggregateSessionSocket.js';
import { SERVICE_SESSION_SOCKET_PATH } from '../../ownerOperations/acceptServiceSessionSocket.js';
import { getEmittingSystemSpec } from '../../ownerOperations/getEmittingSystemSpec.js';
import { requireServiceAccess } from '../../ServiceVersionRepo/requireServiceAccess.js';
import { consumeSessionWebSocketTicket } from '../sessionWebSocketTickets/consumeSessionWebSocketTicket.js';
import type { systemRepoDbConfig } from '../systemRepoDbConfig.js';

import { forwardSessionSocket } from './forwardSessionSocket.js';

const SocketPathSchema = Schema.Literals([
  SERVICE_SESSION_SOCKET_PATH,
  AGGREGATE_SESSION_SOCKET_PATH,
]);
const TicketParamsSchema = Schema.Struct({
  ticket: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u)),
});

/**
 * SystemRepo spends a one-use ticket before forwarding the authorized upgrade.
 * The route selects the Session family and the saved admission supplies the
 * verified identity.
 *
 * 1. Validate the upgrade before touching storage.
 * 2. Consume one matching admission.
 * 3. Recheck access on the addressed release.
 * 4. Route the upgrade through forwardSessionSocket.
 */
export const handleFetch = Effect.fn('SystemRepo.handleFetch', { root: true })(
  function* (props: {
    activate: () => Promise<void>;
    request: Request;
    db: IDb<typeof systemRepoDbConfig>;
    systemId: string;
    env: Cloudflare.Env;
  }) {
    const { request, db, systemId } = props;

    // 1 — Reject a malformed route or repeated ticket parameter before it can
    // spend a valid admission.
    const url = new URL(request.url);
    if (
      request.method !== 'GET' ||
      !Schema.is(SocketPathSchema)(url.pathname)
    ) {
      return new Response('Not found', { status: 404 });
    }
    if (request.headers.get('upgrade') !== 'websocket') {
      return Response.json(
        { message: 'Expected WebSocket upgrade' },
        { status: 426 },
      );
    }
    const params = yield* Schema.decodeUnknownEffect(TicketParamsSchema)(
      Object.fromEntries(url.searchParams),
      { onExcessProperty: 'error' },
    ).pipe(Effect.result);
    if (
      url.searchParams.getAll('ticket').length !== 1 ||
      Result.isFailure(params)
    ) {
      return Response.json(
        { message: 'Missing or invalid WebSocket parameters' },
        { status: 400 },
      );
    }

    yield* Effect.promise(props.activate);
    // 2 — A later failure requires a fresh ticket, even if the socket owner
    // never received this request.
    const admission = yield* consumeSessionWebSocketTicket({
      db,
      ticket: params.success.ticket,
      sessionFamily:
        url.pathname === SERVICE_SESSION_SOCKET_PATH ? 'service' : 'aggregate',
    }).pipe(Effect.result);
    if (Result.isFailure(admission)) {
      const invalid = admission.failure.code.endsWith(
        'websocket-ticket-invalid',
      );
      return Response.json(
        {
          message: invalid
            ? 'WebSocket ticket is invalid or expired'
            : 'Failed to admit WebSocket connection',
        },
        { status: invalid ? 401 : (admission.failure.status ?? 500) },
      );
    }

    // 3 — The user can lose access between issuance and the upgrade. A failed
    // check cannot authorize forwarding.
    const spent = admission.success;
    const allowed = yield* Effect.gen(function* () {
      if (spent.kind === 'serviceActor') {
        return yield* requireServiceAccess({
          ...spent,
          ...spent.serviceSessionLock,
          systemId,
        });
      }
      const { actorName, actorVersion } = spent.aggregateSessionLock.origin;
      const { aggregateName, aggregateVersion } = spent;
      return yield* getEmittingSystemSpec({
        aggregateName,
        aggregateVersion,
      }).pipe(
        Effect.flatMap(spec =>
          requireRegisteredSessionAccess({
            session: {
              ...spent,
              systemId,
              actorName,
              actorVersion,
            },
            spec,
          }),
        ),
      );
    }).pipe(Effect.result);
    if (Result.isFailure(allowed)) {
      return Response.json(
        { message: 'Failed to admit WebSocket connection' },
        {
          status: allowed.failure.code === 'session-access-revoked' ? 401 : 503,
        },
      );
    }

    // 4 — The forwarding step rebuilds the private headers from the stored
    // admission.
    return yield* forwardSessionSocket({
      request,
      systemId,
      admission: admission.success,
    });
  },
);
