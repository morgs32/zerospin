import type { IDb } from '@zerospin/core/drizzle/types';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import type { Connection } from 'partyserver';

import { requireServiceAccess } from '../ServiceVersionRepo/requireServiceAccess.js';

import type { IServiceConnectionState } from './connectionState.js';
import { disposeConnection } from './disposeConnection.js';
import type { IServiceProjectionKey } from './serviceActorVersionChainName.js';

export function accessClose(error: unknown) {
  if (!Schema.is(Schema.Struct({ code: Schema.String }))(error)) return;
  const { code: reason } = error;
  switch (reason) {
    case 'session-access-expired':
      return { code: 4001, reason };
    case 'session-access-revoked':
      return { code: 4003, reason };
    case 'session-access-unavailable':
      return { code: 1011, reason };
    default:
      return undefined;
  }
}

/** A transient dependency failure must never tell the Node that its access was revoked. */
export const authorizeSocket = Effect.fn(
  'ServiceActorVersionChain.authorizeSocket',
)(function* (props: {
  db: IDb;
  key: IServiceProjectionKey;
  connection: Connection<IServiceConnectionState>;
  admission: IServiceConnectionState;
}) {
  const { db, key, connection, admission } = props;
  return yield* requireServiceAccess({ ...key, claims: admission.claims }).pipe(
    Effect.as(true),
    Effect.catch(error =>
      Effect.sync(() => {
        disposeConnection({
          db,
          connection,
          ...(accessClose(error) ?? {
            code: 1011,
            reason: 'session-access-unavailable',
          }),
        });
        return false;
      }),
    ),
  );
});
