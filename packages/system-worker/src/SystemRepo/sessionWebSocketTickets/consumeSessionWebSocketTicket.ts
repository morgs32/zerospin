import type { IDb } from '@zerospin/core/drizzle/types';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import { and, eq } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { systemRepoDbConfig } from '../systemRepoDbConfig.js';

import { hashSessionTicket } from './hashSessionTicket.js';
import {
  sessionAdmissionFamily,
  type ISessionFamily,
} from './SessionAdmissionSchema.js';

/**
 * SystemRepo.handleFetch must obtain a saved admission at most once, even if two
 * socket upgrades present the same ticket.
 *
 * 1. Derive the lookup key.
 * 2. Claim the row with a single delete.
 * 3. Check the spent admission.
 */
export const consumeSessionWebSocketTicket = Effect.fn(
  'SystemRepo.consumeSessionWebSocketTicket',
)(function* (props: {
  db: IDb;
  ticket: string;
  sessionFamily: ISessionFamily;
}) {
  const { sessionFamily, ticket, db } = props;

  const invalid = () =>
    makeZerospinError({
      code:
        sessionFamily === 'aggregate'
          ? 'aggregate-session-websocket-ticket-invalid'
          : 'service-session-websocket-ticket-invalid',
      message: 'Session WebSocket ticket is invalid or expired',
    });

  // 1 — Malformed input has no storage lookup. Only the digest is needed to locate
  // the admission.
  if (!/^[A-Za-z0-9_-]{43}$/u.test(ticket)) return yield* invalid();
  const ticketHash = yield* hashSessionTicket(ticket);
  const table = systemRepoDbConfig.schema.sessionWebSocketTickets;

  // 2 — DELETE RETURNING makes one caller the winner. A request on the other
  // family’s route cannot consume this ticket.
  const row = db
    .delete(table)
    .where(
      and(
        eq(table.ticketHash, ticketHash),
        eq(table.sessionFamily, sessionFamily),
      ),
    )
    .returning()
    .get();
  if (row === undefined) return yield* invalid();

  // 3 — An expired or unreadable row stays spent. Returning an admission requires
  // both a live deadline and consistent family information.
  const decodedSessionWebSocketTicket = yield* Schema.decodeUnknownEffect(
    systemRepoDbConfig.tables.sessionWebSocketTickets.codec,
  )(row, { onExcessProperty: 'error' }).pipe(
    mapParseError({
      code: 'session-websocket-ticket-row-invalid',
      prefix: 'Invalid spent session admission',
    }),
  );
  if (
    sessionAdmissionFamily(decodedSessionWebSocketTicket.admission) !==
      decodedSessionWebSocketTicket.sessionFamily ||
    decodedSessionWebSocketTicket.expiresAt.getTime() <= Date.now()
  ) {
    return yield* invalid();
  }
  return decodedSessionWebSocketTicket.admission;
});
