import { aggregateNodeNetwork } from '@zerospin/browser/AggregateNode/aggregateNodeNetwork';
import type { IAggregateNodeRequest } from '@zerospin/browser/AggregateNode/aggregateNodeRequest';
import { AggregateNodeSynchronization } from '@zerospin/browser/AggregateNode/AggregateNodeSynchronization';
import { makeAggregateNodeBaseline } from '@zerospin/browser/AggregateNode/makeAggregateNodeBaseline';
import { makeAggregateNodeDefinition } from '@zerospin/browser/AggregateNode/makeAggregateNodeDefinition';
import type { IVerifiedAggregateAdmission } from '@zerospin/browser/AggregateNode/verifiedAggregateAdmission';
import { awaitConnectionStep } from '@zerospin/browser/Node/awaitConnectionStep';
import { BrowserRpc } from '@zerospin/browser/Node/BrowserRpc';
import { closeNodeStorageOwner } from '@zerospin/browser/Node/closeNodeStorageOwner';
import { makeNodeAuthentication } from '@zerospin/browser/Node/makeNodeAuthentication';
import { localDevelopmentHistory } from '@zerospin/browser/Node/selectDevelopmentStorage';
import { AggregateNode } from '@zerospin/core/AggregateNode/AggregateNode';
import { hasAggregateNodeCheckpoint } from '@zerospin/core/AggregateNode/hasAggregateNodeCheckpoint';
import { makeAggregateNodeOptimisticView } from '@zerospin/core/AggregateNode/makeAggregateNodeOptimisticView';
import { aggregateSessionRepoDbConfig } from '@zerospin/core/aggregateSession/aggregateSessionRepoDbConfig';
import { SessionIdentityClaimsSchema } from '@zerospin/core/aggregateSession/sessionIdentityBindings';
import type { IAnyAggregateSessionDefinition } from '@zerospin/core/aggregateSession/types';
import { makeResourceDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { assertAggregateSessionClaims } from '@zerospin/core/identity/sameSessionIdentity';
import type { IAggregateAuthenticationRequest } from '@zerospin/core/identity/types';
import { nodeProjectionDefinition } from '@zerospin/core/Node/nodeProjectionDefinition';
import { sessionKey } from '@zerospin/core/Node/sessionKey';
import type { INodeStatus } from '@zerospin/core/Node/types';
import { isZerospinError, makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { isEqual } from 'es-toolkit';

import type { IAggregateNativeConfiguration } from './decodeAggregateNativeSessionInputs.ts';
import { makeNativeNodeDb } from './makeNativeNodeDb.ts';
import {
  readNativeSessionBinding,
  saveNativeSessionBinding,
} from './nativeSessionBindings.ts';
import { openNativeSqlite } from './openNativeSqlite.ts';
import {
  connectedNativeReplicaVersion,
  preflightConnectedNativeStorage,
} from './preflightConnectedNativeStorage.ts';

/*
 * The Swift executor holds the directory lease for this entire lifetime.
 * 1. Locate the expected producer and inspect existing storage read-only.
 * 2. Verify the first binding online or restore it for offline use.
 * 3. Own the Node, its optimistic view and synchronization until drainage.
 * 4. Install the initial authenticated snapshot exactly once.
 */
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
  // 1 — The full identity and local account select the pair, even for a shared projection.
  const expected = yield* Effect.promise(() =>
    makeAggregateNodeDefinition(request, claims, configuration.aggregateId),
  );
  const key = yield* Effect.promise(() => sessionKey(expected.identity));
  const binding = readNativeSessionBinding(key);
  const generation = binding?.generation ?? 0;
  const fileKey = generation === 0 ? key : `${key}_${generation}`;
  const retained = binding?.claims;
  // A confirmed denial severs both files before a later grant can open them.
  // No file is deleted. A new grant must acquire a new producer and baseline.
  const retireBinding = () =>
    saveNativeSessionBinding(key, generation + 1, null);
  if (signal.aborted) return yield* Effect.interrupt;
  const config = makeResourceDbConfig({
    models: sessionDefinition.models,
    serviceModels: sessionDefinition.serviceModels,
    projected: true,
    otherTables: aggregateSessionRepoDbConfig.tables,
  });
  const replicaDbConfig = {
    ...config,
    definition: nodeProjectionDefinition(config.definition),
  };
  yield* Effect.promise(() =>
    preflightConnectedNativeStorage({
      key,
      fileKey,
      aggregateId: configuration.aggregateId,
      projection: retained?.projection,
      replica: replicaDbConfig.definition,
      sessionDefinition,
    }),
  );
  // 2 — Keep original claims stable when a renewed ticket changes the expiry.
  if (retained) assertAggregateSessionClaims(claims, retained);
  let bound = retained;
  let renewal: IVerifiedAggregateAdmission['renewal'];
  const authentication = makeNodeAuthentication<
    IAggregateAuthenticationRequest,
    IVerifiedAggregateAdmission
  >({
    identity: expected.identity,
    verify: async (admission, verifySignal) => {
      try {
        const ticket = await awaitConnectionStep(
          BrowserRpc.run(
            aggregateNodeNetwork(
              request,
              { admission, renewal: renewal && { ...renewal } },
              bound ?? claims,
            ).ticketProgram(),
          ),
          verifySignal,
        );
        if (signal.aborted || verifySignal.aborted) {
          throw makeZerospinError('node-authentication-cancelled');
        }
        const verified = await makeAggregateNodeDefinition(
          request,
          ticket.claims,
          ticket.aggregateId,
        );
        if (bound && !isEqual(ticket.claims.projection, bound.projection)) {
          return { status: 'rejected' };
        }
        if (!ticket.openProof) {
          throw makeZerospinError('session-identity-binding-invalid');
        }
        const proof = { openProof: ticket.openProof };
        return {
          status: 'verified',
          value: {
            admission,
            renewal: proof,
            identity: verified.identity,
            ticket: ticket.ticket,
            environment: ticket.environment,
            developmentHistory: localDevelopmentHistory(request.apiUrl, ticket),
          },
        };
      } catch (error) {
        if (isZerospinError(error) && error.code === 'session-access-revoked') {
          return { status: 'denied', error };
        }
        return { status: 'failed', error };
      }
    },
  });
  const unregister = authentication.register({}, async () => {
    try {
      return {
        aggregateId: configuration.aggregateId,
        credentials: getCredentials
          ? await getCredentials()
          : configuration.credentials,
      };
    } catch {
      // An application credential provider cannot establish an Actor denial.
      throw makeZerospinError('node-credentials-unavailable');
    }
  });
  yield* Effect.addFinalizer(() => Effect.sync(unregister));
  const authenticate = async (current: AbortSignal) => {
    const verified = await authentication.authenticateFresh(current);
    current.throwIfAborted();
    renewal = verified.renewal;
    return verified;
  };
  let firstAdmission: IVerifiedAggregateAdmission | undefined;
  let definition: typeof expected;
  if (retained) {
    definition = yield* Effect.promise(() =>
      makeAggregateNodeDefinition(request, retained, configuration.aggregateId),
    );
  } else {
    firstAdmission = yield* Effect.tryPromise({
      try: () => authenticate(signal),
      catch: error => error,
    });
    definition = { identity: firstAdmission.identity, lock: request.lock };
    const verified = firstAdmission.identity.claims;
    if (!Schema.is(SessionIdentityClaimsSchema)(verified)) {
      return yield* makeZerospinError('session-identity-binding-invalid');
    }
    bound = verified;
  }

  // 3 — Stop synchronization before closing the leased SQLite handles.
  const client = yield* Effect.acquireRelease(
    Effect.sync(() => openNativeSqlite(`node_${fileKey}`)),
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
    {
      clear: authentication.clear,
      authenticate: async () => {
        const verified = await authentication.authenticate();
        renewal = verified.renewal;
        return verified;
      },
    },
    async send => {
      if (signal.aborted) {
        throw makeZerospinError('node-authentication-cancelled');
      }
      send();
    },
    undefined,
    undefined,
    undefined,
    async () => retireBinding,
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
  // 4 — A complete checkpoint needs no new registration or snapshot.
  yield* Effect.promise(() => node.initializeConnectedStorage());
  const initial = yield* Effect.promise(() => node.snapshot());
  if (!hasAggregateNodeCheckpoint(initial.metadata)) {
    if (initial.nodeIndex !== 0 || initial.pushIndex !== 0) {
      return yield* makeZerospinError('node-baseline-checkpoint-invalid');
    }
    firstAdmission ??= yield* Effect.tryPromise({
      try: () => authenticate(signal),
      catch: error => error,
    });
    const verified = firstAdmission;
    const network = aggregateNodeNetwork(
      request,
      verified,
      verified.identity.claims,
    );
    yield* Effect.tryPromise({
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
    const snapshot = yield* Effect.tryPromise({
      try: () =>
        awaitConnectionStep(network.snapshot(initial.metadata.nodeId), signal),
      catch: error => error,
    });
    if (
      Schema.decodeUnknownOption(SessionIdentityClaimsSchema, {
        onExcessProperty: 'error',
      })(snapshot.claims)._tag === 'None'
    ) {
      return yield* makeZerospinError('session-identity-binding-invalid');
    }
    assertAggregateSessionClaims(verified.identity.claims, snapshot.claims);
    if (
      snapshot.aggregateId !== configuration.aggregateId ||
      !isEqual(snapshot.claims.projection, verified.identity.claims.projection)
    ) {
      return yield* makeZerospinError('node-authentication-identity-mismatch');
    }
    if (
      localDevelopmentHistory(request.apiUrl, snapshot)?.id !==
      verified.developmentHistory?.id
    ) {
      return yield* makeZerospinError('node-development-history-mismatch');
    }
    const baseline = makeAggregateNodeBaseline(snapshot);
    if (signal.aborted) return yield* Effect.interrupt;
    if (!retained && bound) saveNativeSessionBinding(key, generation, bound);
    yield* Effect.promise(() => node.initializeBaseline(baseline));
    yield* Effect.promise(() => node.authenticated(verified.identity));
  } else if (!retained) {
    return yield* makeZerospinError('native-session-storage-reset-required');
  }
  return {
    key,
    fileKey,
    retireBinding,
    node,
    definition,
    replicaDbConfig,
    storageVersion: connectedNativeReplicaVersion,
    firstAdmission,
    authentication: { ...authentication, authenticateFresh: authenticate },
    synchronization,
    close,
  };
});
export type IAggregateNativeNodeOwner = Effect.Success<
  ReturnType<typeof openAggregateNativeNodeOwner>
>;
