import type { Connection } from 'partyserver';

import type { IActorInitializationStatus } from './makeActorEnrollment.js';

/** Registration precedes the Repo status read. A later read cannot move a socket back from ready. */
export function reportActorInitialization<State extends { phase: string }>(
  connection: Connection<State>,
  status: IActorInitializationStatus,
  awaitResume: (state: NonNullable<Connection<State>['state']>) => void,
) {
  const state = connection.state;
  if (state?.phase !== 'initializing' || connection.readyState !== 1) return;
  try {
    if (status.status === 'failed') {
      connection.setState(null);
      connection.send(
        JSON.stringify({ type: 'initialization-failed', code: status.code }),
      );
      connection.close(4004, 'actor-initialization-failed');
      return;
    }
    if (status.status === 'ready') {
      awaitResume(state);
    }
    connection.send(JSON.stringify({ type: status.status }));
  } catch {
    // Disconnect the broken transport so a reconnect reads the durable status again.
    connection.close(1011, 'actor-initialization-send-failed');
  }
}
