import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Semaphore from 'effect/Semaphore';
import type { Connection, Server } from 'partyserver';

import type { IState } from '../actorSocket/types.js';
import type { IRepoAlarms } from '../makeDORepo/makeRepoAlarms.js';
import { makeRecoveryRegistry } from '../makeRecoveryRegistry/makeRecoveryRegistry.js';
import { getServiceActorVersionRepo } from '../ownerOperations/releaseRepoNamespaces.js';
import type { IServiceActorVersionKey } from '../ServiceActorExposedArchive/serviceActorArchive.js';

interface IReleaseDemand {
  key: IServiceActorVersionKey;
  wanted: boolean;
  applied: boolean;
  revision: number;
}

const prefix = 'service-session-demand/';
const revisionKey = 'service-session-demand-revision';

/** ServiceActorChain owns socket lifetime. The addressed Actor Repo owns the feed. */
export function serviceSessionDemand<R>(options: {
  storage: Pick<DurableObjectStorage, 'kv' | 'transactionSync'>;
  alarms: IRepoAlarms<R>;
  getConnection: Server['getConnection'];
  getConnections: Server['getConnections'];
}) {
  const { alarms, getConnection, getConnections, storage } = options;
  const { kv } = storage;
  const recovery = makeRecoveryRegistry(alarms);
  const writes = Semaphore.makeUnsafe(1);
  const entries = () => kv.list<IReleaseDemand>({ prefix });
  function hasSocket({
    serviceVersion,
    actorVersion,
  }: IServiceActorVersionKey) {
    for (const socket of getConnections<IState>()) {
      const state = socket.state;
      if (
        socket.readyState === WebSocket.OPEN &&
        state?.sessionDemand &&
        state.ownerVersion === serviceVersion &&
        state.actorVersion === actorVersion
      ) {
        return true;
      }
    }
    return false;
  }
  const pending = () =>
    Array.from(entries()).some(
      ([, entry]) => !entry.applied || entry.wanted !== hasSocket(entry.key),
    );

  const reconcile = Effect.fn('ServiceActorChain.reconcileSessionDemand')(
    function* (marker: string) {
      const stored = kv.get<IReleaseDemand>(marker);
      if (!stored) return;
      const { key } = stored;
      const wanted = hasSocket(key);
      if (wanted === stored.wanted && stored.applied) return;
      // Retain the next revision before sending. A delayed request cannot
      // restore old demand after the Actor Repo observes a newer revision.
      const entry =
        wanted === stored.wanted
          ? stored
          : storage.transactionSync(() => {
              const revision = (kv.get<number>(revisionKey) ?? 0) + 1;
              const next = { key, wanted, applied: false, revision };
              kv.put(revisionKey, revision);
              kv.put(marker, next);
              return next;
            });
      const repo = yield* getServiceActorVersionRepo({ key });
      yield* Effect.promise(() =>
        repo.setSessionPresence(entry.revision, entry.wanted),
      ).pipe(Effect.flatMap(readRpcEnvelope));
      if (entry.wanted || hasSocket(key)) {
        kv.put(marker, { ...entry, applied: true });
      } else {
        kv.delete(marker);
      }
    },
    writes.withPermits(1),
  );

  recovery.register(
    'reconcileServiceSessionDemand',
    Effect.gen(function* () {
      const results = yield* Effect.forEach(entries(), ([marker]) =>
        reconcile(marker).pipe(Effect.exit),
      );
      for (const result of results) {
        if (Exit.isFailure(result)) yield* Effect.failCause(result.cause);
      }
    }),
    pending,
  );

  return {
    connect: Effect.fn('ServiceActorChain.connectSessionDemand')(function* (
      connection: Connection<IState>,
      state: IState,
      key: IServiceActorVersionKey,
    ) {
      const marker = prefix + key.serviceVersion + '/' + key.actorVersion;
      const tracked = yield* recovery.commitWithRecovery(
        Effect.sync(() => {
          const current = connection.state;
          if (
            getConnection(connection.id) !== connection ||
            connection.readyState !== WebSocket.OPEN ||
            current?.binding !== state.binding
          ) {
            return false;
          }
          if (!kv.get(marker)) {
            kv.put(marker, {
              key,
              wanted: false,
              applied: true,
              revision: 0,
            } satisfies IReleaseDemand);
          }
          connection.setState({ ...current, sessionDemand: true });
          return true;
        }),
      );
      if (tracked) yield* reconcile(marker);
    }),
    wake() {
      if (pending()) alarms.start(alarms.reconcile());
    },
  };
}
