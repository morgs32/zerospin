import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import type { IZerospinErrorJson } from '@zerospin/error';
import type { IRpcEnvelope } from '@zerospin/logger';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import type { Connection } from 'partyserver';

import { actorCommandIdentity } from '../actorCommandHistory/actorCommandIdentity.js';
import type { IAggregateSessionConnectionState } from '../aggregateSessionChain/connectionState.js';
import { runWorkerInvocation } from '../runWorkerInvocation/runWorkerInvocation.js';
import type { IServiceConnectionState } from '../ServiceActorVersionChain/connectionState.js';
import { authoredReleaseRepoRuntime } from '../workerConfiguration/workerConfiguration.js';

import type { IActorInitializationStatus } from './makeActorEnrollment.js';

type IActorSocketState =
  | IServiceConnectionState
  | IAggregateSessionConnectionState;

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

/** Return the upgrade as soon as the waiter is installed; status lookup can cold-start the Repo. */
export function observeActorInitialization<
  State extends IActorSocketState,
>(props: {
  connection: Connection<State>;
  ctx: Pick<DurableObjectState, 'waitUntil'>;
  getRepo: (identity: typeof actorCommandIdentity.Type) => Effect.Effect<
    {
      getInitializationStatus(): Promise<
        IRpcEnvelope<IActorInitializationStatus, IZerospinErrorJson>
      >;
    },
    unknown
  >;
  report: (status: IActorInitializationStatus) => void;
}) {
  return Effect.sync(() => {
    const { connection, ctx, getRepo, report } = props;
    const state = connection.state;
    if (state?.phase !== 'initializing') return;
    report({ status: 'initializing' });
    const read = Effect.gen(function* () {
      const identity = yield* Schema.decodeUnknownEffect(
        Schema.toType(actorCommandIdentity),
      )(state.claims.identity);
      const actorRepo = yield* getRepo(identity);
      const status = yield* Effect.promise(() =>
        actorRepo.getInitializationStatus(),
      ).pipe(Effect.flatMap(readRpcEnvelope));
      if (status.status !== 'initializing') report(status);
    }).pipe(
      Effect.catchCause(cause =>
        Effect.logError(
          'Could not read actor initialization status',
          cause,
        ).pipe(
          Effect.andThen(
            Effect.sync(() => {
              if (
                connection.state?.phase === 'initializing' &&
                connection.readyState === 1
              ) {
                connection.close(
                  1011,
                  'actor-initialization-status-unavailable',
                );
              }
            }),
          ),
        ),
      ),
    );
    ctx.waitUntil(
      authoredReleaseRepoRuntime.managedRuntime.runPromise(
        runWorkerInvocation(read),
      ),
    );
  });
}
