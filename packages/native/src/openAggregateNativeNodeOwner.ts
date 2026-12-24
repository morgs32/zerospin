import { aggregateNodeNetwork } from '@zerospin/browser/AggregateNode/aggregateNodeNetwork';
import type { IAggregateNodeRequest } from '@zerospin/browser/AggregateNode/aggregateNodeRequest';
import { AggregateNodeSynchronization } from '@zerospin/browser/AggregateNode/AggregateNodeSynchronization';
import { makeAggregateNodeBaseline } from '@zerospin/browser/AggregateNode/makeAggregateNodeBaseline';
import { makeAggregateNodeDefinition } from '@zerospin/browser/AggregateNode/makeAggregateNodeDefinition';
import type { IVerifiedAggregateAdmission } from '@zerospin/browser/AggregateNode/verifiedAggregateAdmission';
import { awaitConnectionStep } from '@zerospin/browser/Node/awaitConnectionStep';
import { closeNodeStorageOwner } from '@zerospin/browser/Node/closeNodeStorageOwner';
import { makeNodeAuthentication } from '@zerospin/browser/Node/makeNodeAuthentication';
import { NodePreparationTimeoutError } from '@zerospin/browser/Node/NodeErrors';
import { localDevelopmentHistory } from '@zerospin/browser/Node/selectDevelopmentStorage';
import { AggregateNode } from '@zerospin/core/AggregateNode/AggregateNode';
import { hasAggregateNodeCheckpoint } from '@zerospin/core/AggregateNode/hasAggregateNodeCheckpoint';
import { makeAggregateNodeOptimisticView } from '@zerospin/core/AggregateNode/makeAggregateNodeOptimisticView';
import { aggregateSessionRepoDbConfig } from '@zerospin/core/aggregateSession/aggregateSessionRepoDbConfig';
import type { IAnyAggregateSessionDefinition } from '@zerospin/core/aggregateSession/types';
import { makeResourceDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import type { IAggregateAuthenticationRequest } from '@zerospin/core/identity/types';
import { nodeProjectionDefinition } from '@zerospin/core/Node/nodeProjectionDefinition';
import { sessionKey } from '@zerospin/core/Node/sessionKey';
import type { INodeStatus } from '@zerospin/core/Node/types';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';

import type { IAggregateNativeConfiguration } from './decodeAggregateNativeSessionInputs.ts';
import { makeNativeNodeDb } from './makeNativeNodeDb.ts';
import { openNativeSqlite } from './openNativeSqlite.ts';
import { preflightConnectedNativeStorage } from './preflightConnectedNativeStorage.ts';

/** The Swift executor's directory lease owns this Node file and its finite SQL drain. */
export const openAggregateNativeNodeOwner = Effect.fn(
  'openAggregateNativeNodeOwner',
)(function* (props: {
  sessionDefinition: IAnyAggregateSessionDefinition;
  request: IAggregateNodeRequest;
  claims: Readonly<Record<string, unknown>>;
  configuration: IAggregateNativeConfiguration;
  getCredentials: (() => Promise<Readonly<Record<string, unknown>>>) | null;
  onSynchronizationBlocked(state: INodeStatus): void;
  signal: AbortSignal;
}) {
  const {
    sessionDefinition,
    request,
    claims,
    configuration,
    getCredentials,
    onSynchronizationBlocked,
    signal,
  } = props;
  const definition = yield* Effect.promise(() =>
    makeAggregateNodeDefinition(request, claims, configuration.aggregateId),
  );
  const key = yield* Effect.promise(() => sessionKey(definition.identity));
  if (signal.aborted) return yield* Effect.interrupt;
  const config = makeResourceDbConfig({
    models: sessionDefinition.models,
    projected: true,
    otherTables: aggregateSessionRepoDbConfig.tables,
  });
  const replicaDbConfig = {
    ...config,
    definition: nodeProjectionDefinition(config.definition),
  };
  yield* Effect.promise(() =>
    preflightConnectedNativeStorage(key, replicaDbConfig.definition),
  );
  const client = yield* Effect.acquireRelease(
    Effect.sync(() => openNativeSqlite(`node_${key}`)),
    owned => Effect.sync(() => owned.sqlite3.close(owned.db)),
  );
  const db = makeNativeNodeDb(client);
  const context = yield* Effect.context<unknown>();
  const view = yield* Effect.acquireRelease(
    Effect.promise(() =>
      makeAggregateNodeOptimisticView({
        sessionDefinition,
        openMemory: async () => openNativeSqlite(':memory:'),
        runSync: program => Effect.runSyncWith(context)(program),
      }),
    ),
    view => Effect.sync(() => view.close()),
  );
  const node = new AggregateNode(db, definition, view, sessionDefinition);
  yield* Effect.addFinalizer(() => Effect.promise(() => node.close()));
  const authentication = makeNodeAuthentication<
    IAggregateAuthenticationRequest,
    IVerifiedAggregateAdmission & {
      snapshot: ReturnType<typeof makeAggregateNodeBaseline>;
    }
  >({
    identity: definition.identity,
    verify: async (admission, verifySignal) => {
      try {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const local = await Promise.race([
          node.snapshot(),
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () =>
                reject(
                  NodePreparationTimeoutError.make({
                    extra: { timeoutMs: 5000 },
                  }),
                ),
              5000,
            );
          }),
        ]).finally(() => clearTimeout(timer));
        if (signal.aborted || verifySignal.aborted) {
          throw makeZerospinError('node-authentication-cancelled');
        }
        const nodeId = local.metadata.nodeId;
        const snapshot = await awaitConnectionStep(
          aggregateNodeNetwork(request, admission, claims).snapshot(nodeId),
          verifySignal,
        );
        if (signal.aborted || verifySignal.aborted) {
          throw makeZerospinError('node-authentication-cancelled');
        }
        const verified = await makeAggregateNodeDefinition(
          request,
          snapshot.claims,
          snapshot.aggregateId,
        );
        return {
          status: 'verified',
          value: {
            admission,
            identity: verified.identity,
            snapshot: makeAggregateNodeBaseline(snapshot),
            environment: snapshot.environment,
            developmentHistory: localDevelopmentHistory(
              request.apiUrl,
              snapshot,
            ),
          },
        };
      } catch (error) {
        return { status: 'failed', error };
      }
    },
  });
  const unregister = authentication.register({}, async () => ({
    aggregateId: configuration.aggregateId,
    credentials: getCredentials
      ? await getCredentials()
      : configuration.credentials,
  }));
  yield* Effect.addFinalizer(() => Effect.sync(unregister));
  const synchronization = new AggregateNodeSynchronization(
    {
      authenticated: node.authenticated.bind(node),
      rejectAuthentication: node.rejectAuthentication.bind(node),
      status: node.status.bind(node),
      synchronizationProgress: node.synchronizationProgress.bind(node),
      nextPush: node.nextPush.bind(node),
      admitted: node.admitted.bind(node),
      admissionRejected: node.admissionRejected.bind(node),
      receiveCommand: node.receiveCommand.bind(node),
      connectionState(state, error) {
        node.connectionState(state, error);
        // A terminal failure must cancel waiters even if an earlier allocation
        // is still in flight. The subscription alone installs command evidence.
        if (state === 'blocked') onSynchronizationBlocked(node.status());
      },
    },
    request,
    authentication,
    async send => {
      if (signal.aborted) {
        throw makeZerospinError('node-authentication-cancelled');
      }
      send();
    },
  );
  let closed: Promise<void> | undefined;
  const close = (): Promise<void> => {
    if (closed !== undefined) return closed;
    let resolve!: () => void;
    let reject!: (error: unknown) => void;
    const closing = new Promise<void>((completed, failed) => {
      resolve = completed;
      reject = failed;
    });
    closed = closing;
    void closeNodeStorageOwner({
      connections: {
        close() {
          try {
            authentication.clear();
          } finally {
            unregister();
          }
        },
      },
      synchronization,
      node,
    }).then(resolve, reject);
    return closing;
  };
  yield* Effect.addFinalizer(() => Effect.promise(close));
  if (signal.aborted) return yield* Effect.interrupt;
  yield* Effect.promise(() => node.initializeConnectedStorage());
  const initial = yield* Effect.promise(() => node.snapshot());
  if (!hasAggregateNodeCheckpoint(initial.metadata)) {
    if (initial.nodeIndex !== 0 || initial.pushIndex !== 0) {
      return yield* makeZerospinError('node-baseline-checkpoint-invalid');
    }
    const verified = yield* Effect.tryPromise({
      try: () => awaitConnectionStep(authentication.authenticate(), signal),
      catch: error => error,
    });
    const network = aggregateNodeNetwork(
      request,
      verified.admission,
      verified.identity.claims,
    );
    const registration = yield* Effect.tryPromise({
      try: () =>
        awaitConnectionStep(
          network.register(
            initial.metadata.nodeId,
            true,
            verified.developmentHistory?.id,
          ),
          signal,
        ),
      catch: error => error,
    });
    let baseline = verified.snapshot;
    if (registration === 'registered') {
      const fresh = yield* Effect.tryPromise({
        try: () =>
          awaitConnectionStep(
            network.snapshot(initial.metadata.nodeId),
            signal,
          ),
        catch: error => error,
      });
      if (
        localDevelopmentHistory(request.apiUrl, fresh)?.id !==
        verified.developmentHistory?.id
      ) {
        return yield* makeZerospinError('node-development-history-mismatch');
      }
      baseline = makeAggregateNodeBaseline(fresh);
    }
    if (signal.aborted) return yield* Effect.interrupt;
    yield* Effect.promise(() => node.initializeBaseline(baseline));
    yield* Effect.promise(() => node.authenticated(verified.identity));
  }
  return {
    key,
    node,
    definition,
    replicaDbConfig,
    authentication,
    synchronization,
    close,
  };
});
export type IAggregateNativeNodeOwner = Effect.Success<
  ReturnType<typeof openAggregateNativeNodeOwner>
>;
