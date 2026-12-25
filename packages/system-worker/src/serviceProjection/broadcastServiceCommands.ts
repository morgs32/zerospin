import type { IDb } from '@zerospin/core/drizzle/types';
import { filterServiceBrowserCommand } from '@zerospin/core/serviceSession/filterServiceBrowserCommand';
import { System } from '@zerospin/core/system/System';
import * as Effect from 'effect/Effect';
import { isEqual, omit } from 'es-toolkit';
import type { Connection } from 'partyserver';

import type { appendExposedCommands } from '../ServiceActorVersionChain/appendExposedCommands.js';
import { authorizeSocket } from '../ServiceActorVersionChain/authorizeSocket.js';
import type { IServiceConnectionState } from '../ServiceActorVersionChain/connectionState.js';
import { disposeConnection } from '../ServiceActorVersionChain/disposeConnection.js';
import { readServiceConnectionCapabilities } from '../ServiceActorVersionChain/readServiceConnectionCapabilities.js';
import type { IServiceProjectionKey } from '../ServiceActorVersionChain/serviceActorVersionChainName.js';

/** Isolate every bound-capability read, socket send and disposal from durable append acknowledgement. */
export const broadcastServiceCommands = Effect.fn(
  'ServiceProjection.broadcastCommands',
)(function* (props: {
  db: IDb;
  key: IServiceProjectionKey;
  broadcasts: Effect.Success<ReturnType<typeof appendExposedCommands>>;
  connections: () => Iterable<Connection<IServiceConnectionState>>;
}) {
  const { db, key, broadcasts, connections } = props;
  const system = yield* System;
  if (!broadcasts.length) return;
  // Capture live recipients before the first await. A later join replays this whole append.
  const recipients = Array.from(connections(), connection => ({
    connection,
    admitted: readServiceConnectionCapabilities({
      db,
      key,
      system,
      connection,
    }),
  }));
  yield* Effect.forEach(
    recipients,
    ({ connection, admitted }) =>
      Effect.gen(function* () {
        const invalid = () =>
          disposeConnection({
            db,
            connection,
            code: 4003,
            reason: 'state-required',
            message: {
              type: 'state-required',
              reason: 'connection-state-invalid',
            },
          });
        if (admitted === null) {
          invalid();
          return;
        }
        if (admitted.state.phase !== 'live') return;
        if (
          !(yield* authorizeSocket({
            db,
            key,
            connection,
            admission: admitted.state,
          }))
        ) {
          return;
        }
        const current = readServiceConnectionCapabilities({
          db,
          key,
          system,
          connection,
        });
        if (connection.readyState !== 1) return;
        if (
          current?.state.phase !== 'live' ||
          // A concurrent push may start or finish while this read is pending.
          !isEqual(
            omit(current.state, ['admissionPushIndex']),
            omit(admitted.state, ['admissionPushIndex']),
          ) ||
          !isEqual(current.models, admitted.models) ||
          !isEqual(current.contractVersions, admitted.contractVersions)
        ) {
          invalid();
          return;
        }
        for (const { output, owner } of broadcasts) {
          connection.send(
            JSON.stringify({
              type: 'commands',
              commands: [
                filterServiceBrowserCommand(
                  output,
                  admitted.models,
                  admitted.state,
                  owner,
                ),
              ],
            }),
          );
        }
      }).pipe(
        Effect.catchCause(() =>
          Effect.sync(() => {
            try {
              disposeConnection({
                db,
                connection,
                code: 1011,
                reason: 'service-session-output-send-failed',
              });
            } catch {
              /* Socket cleanup cannot reject a committed history append. */
            }
          }),
        ),
      ),
    { concurrency: 'unbounded', discard: true },
  );
});
