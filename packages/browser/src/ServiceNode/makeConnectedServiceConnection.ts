import { assertSessionClaims } from '@zerospin/core/identity/assertSessionClaims';
import { encodeNodeFailure } from '@zerospin/core/Node/encodeNodeFailure';
import { sessionKey } from '@zerospin/core/Node/sessionKey';
import type { IServiceNodeSnapshot } from '@zerospin/core/ServiceNode/ServiceNode';
import type {
  ISubmission,
  ISubmissionRequest,
} from '@zerospin/core/submission/types';
import {
  ensureZerospinError,
  isZerospinError,
  makeZerospinError,
  type IAnyError,
  type IResult,
  type IZerospinErrorJson,
} from '@zerospin/error';
import { newMessagePortRpcSession, RpcStub } from 'capnweb';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import type * as Scope from 'effect/Scope';
import { isEqual } from 'es-toolkit';

import type { ICredentialsAdmission } from '../browserSession/types.ts';
import { withConnectedUserRevision } from '../connectedUser.ts';
import { acquireWorkerPort } from '../Node/acquireWorkerPort.ts';
import { admissionValue } from '../Node/admissionValue.ts';
import { assertWorkerArtifact } from '../Node/assertWorkerArtifact.ts';
import { AuthenticationRejectedHttpStatusSchema } from '../Node/AuthenticationRejectedHttpStatusSchema.ts';
import { awaitConnectionStep } from '../Node/awaitConnectionStep.ts';
import { isBrowserOffline } from '../Node/isBrowserOffline.ts';
import { isRenewalUnavailable } from '../Node/isRenewalUnavailable.ts';
import { makeWorkerConnectionDiagnostics } from '../Node/makeWorkerConnectionDiagnostics.ts';
import { serviceJournals } from '../Node/nodeJournals.ts';
import { makeServiceNodeNamespace } from '../Node/nodeStorageNamespaces.ts';
import { publicRpcError, restoreRpcError } from '../Node/publicRpcError.ts';
import type {
  IServiceReplica,
  IServiceReplicaConnection,
} from '../sessionReplica/replicaConnection.ts';
import { makeServiceSharedWorkerName } from '../sharedWorkerNames.ts';
import { sharedWorkerVersion } from '../sharedWorkerVersion.ts';

import { makeServiceNodeDefinition } from './makeServiceNodeDefinition.ts';
import { makeServiceTabJournal } from './recoverServiceTabJournal.ts';
import type {
  IServiceBrowserSessionApi,
  IServiceBrowserSink,
} from './ServiceBrowserSessionApi.ts';
import {
  makeServiceSharedWorkerRoutingKey,
  type IServiceNodeRequest,
} from './serviceNodeRequest.ts';
import {
  serviceSessionDiscovery,
  serviceStorageLock,
} from './serviceSessionDiscovery.ts';
import type { ServiceSharedWorkerApi } from './ServiceSharedWorkerApi.ts';

export function makeConnectedServiceConnection(props: {
  sessionId: string;
  signal: AbortSignal;
  retryConnection?: true | undefined;
  diagnostics?:
    | {
        recordPhase(
          phase: string,
          durationMs: number,
          outcome: 'ready' | 'failed' | 'cancelled',
          errorCode: string | null,
        ): void;
      }
    | undefined;
  onProtocolFailure(error: unknown): void;
  userId: string;
  revision: number;
  offline: boolean;
  sharedWorkerUrl: string;
  request: Omit<IServiceNodeRequest, 'localAccountId'>;
  getAdmission(): Promise<
    IResult<ICredentialsAdmission, IAnyError | IZerospinErrorJson>
  >;
  boundClaims?: Readonly<Record<string, unknown>> | undefined;
}): IServiceReplicaConnection & {
  readSubmissions(request: ISubmissionRequest): Promise<readonly ISubmission[]>;
  start(replica: IServiceReplica): Effect.Effect<void, IAnyError, Scope.Scope>;
} {
  const {
    sessionId,
    signal,
    retryConnection,
    diagnostics,
    onProtocolFailure,
    userId,
    revision,
    offline,
    sharedWorkerUrl,
    request: selection,
    getAdmission,
    boundClaims,
  } = props;
  const request = { ...selection, localAccountId: userId };
  let replica: IServiceReplica;
  let disposed = false;
  let signedOut = false;
  let namespaceLost = false;
  let retryFirstAttachment = retryConnection;
  let firstSessionAttempt: true | undefined = true;
  let firstStart: Promise<void> | null = null;
  let disposal: Promise<void> | null = null;
  let openingController: AbortController | null = null;
  let nodeEpoch: string | undefined;
  let nodeGeneration = 0;
  let recoveryCallback: RpcStub<
    (error: IZerospinErrorJson) => Promise<void>
  > | null = null;
  let attachmentAvailable = false;
  let api: RpcStub<ServiceSharedWorkerApi> | null = null;
  let node: RpcStub<IServiceBrowserSessionApi> | null = null;
  let releasePort = () => {};
  let callback: RpcStub<IServiceBrowserSink> | null = null;
  let generation = 0;
  let opening: Promise<void> | null = null;
  let lifetime: AbortController | null = null;
  let selectedKey: string | undefined;
  let storageGeneration: number | undefined;
  let unsubscribeRetirement: (() => void) | undefined;
  let verifiedClaims = boundClaims;
  let lastState: IServiceNodeSnapshot['state'] | null = null;
  let removeListeners = () => {};
  let admission: RpcStub<() => Promise<ICredentialsAdmission>>;

  const closeConnection = (retainWorkerLease = false) => {
    attachmentAvailable = false;
    let failure: { error: unknown } | undefined;
    const attempt = (release: () => void) => {
      try {
        release();
      } catch (error) {
        failure ??= { error };
      }
    };
    attempt(removeListeners);
    removeListeners = () => {};
    attempt(() => lifetime?.abort());
    lifetime = null;
    attempt(() => callback?.[Symbol.dispose]());
    attempt(() => recoveryCallback?.[Symbol.dispose]());
    recoveryCallback = null;
    callback = null;
    const closeNode = node;
    node = null;
    const closeApi = api;
    api = null;
    const closePort = releasePort;
    releasePort = () => {};
    const releaseWorker = () => {
      attempt(() => closeNode?.[Symbol.dispose]());
      attempt(() => closeApi?.[Symbol.dispose]());
      attempt(closePort);
      if (failure !== undefined) {
        throw ensureZerospinError({
          code: 'node-connection-release-failed',
          error: failure.error,
        });
      }
    };
    if (retainWorkerLease && failure === undefined) return releaseWorker;
    releaseWorker();
    return undefined;
  };

  /*
   * Bind this tab's Service replica to one live SharedWorker attachment.
   * 1. Reserve a connection generation and retire stale callbacks.
   * 2. Verify the executable before sharing credentials.
   * 3. Attach with the tab's identity and journal reader.
   * 4. Subscribe and install a current Node view before enabling handoff.
   * 5. Classify startup errors only for the generation that still owns the tab.
   */
  const open = (replacingHistory = false): Promise<void> => {
    // 1 — Concurrent starts share the same open. A retired connection cannot publish.
    if (signedOut) return Promise.reject(makeZerospinError('node-signed-out'));
    if (namespaceLost) {
      return Promise.reject(makeZerospinError('node-connection-unavailable'));
    }
    if (disposed) {
      return Promise.reject(makeZerospinError({ code: 'node-tab-detached' }));
    }
    if (opening !== null) return opening;
    const retryAttachment = retryFirstAttachment;
    retryFirstAttachment = undefined;
    const newSessionAttempt = firstSessionAttempt;
    firstSessionAttempt = undefined;
    const current = ++generation;
    const startup = makeWorkerConnectionDiagnostics({
      sharedWorkerUrl,
      sessionName: request.sessionName,
      recordPhase:
        diagnostics === undefined
          ? undefined
          : (phase, durationMs, outcome, errorCode) =>
              diagnostics.recordPhase(
                phase,
                durationMs,
                outcome === 'success' ? 'ready' : 'failed',
                errorCode,
              ),
    });
    startup.step('worker.routing');
    let attachingSharedWorker = false;
    // The retired capability holds the host lease until the new attachment is ready.
    let releaseRetiredWorker: (() => void) | undefined;
    const work = (async () => {
      releaseRetiredWorker = closeConnection(replacingHistory);
      const controller = new AbortController();
      openingController = controller;
      const signal = controller.signal;
      const routingKey = await awaitConnectionStep(
        makeServiceSharedWorkerRoutingKey(request),
        signal,
      );
      if (disposed || generation !== current) return;
      startup.complete('worker.routing');
      const name = makeServiceSharedWorkerName(routingKey);
      attachingSharedWorker = true;
      const ready = Promise.withResolvers<void>();
      void ready.promise.catch(() => undefined);
      let broken = false;
      let retired = false;
      let replacementAnnounced = false;
      let awaitingReplacementReady = false;
      let minimumDeliveryGeneration = 0;
      const lost = (event?: unknown) => {
        if (disposed || generation !== current || broken || retired) return;
        if (signedOut) {
          closeConnection();
          return;
        }
        startup.fail({ reason: 'rpc-disconnected', event });
        broken = true;
        attachmentAvailable = false;
        const error =
          event instanceof ErrorEvent && event.error != null
            ? event.error
            : event instanceof Error
              ? event
              : makeZerospinError('node-connection-unavailable');
        ready.reject(error);
        controller.abort();
        replica.connectionFailed({ error });
        try {
          closeConnection();
        } catch {
          // The originating error owns this failed connection.
        }
        replica.state({
          localAvailability: 'unavailable',
          authentication: 'unavailable',
          synchronization: 'offline',
          blockedWork: lastState?.blockedWork ?? false,
          failure: lastState?.failure ?? null,
          admissionRejection: lastState?.admissionRejection ?? null,
        });
      };
      const startupTimeout = setTimeout(() => {
        if (
          disposed ||
          signedOut ||
          generation !== current ||
          broken ||
          retired ||
          signal.aborted
        ) {
          return;
        }
        startup.fail({ reason: 'startup-timeout', timeoutMs: 15000 });
        lost();
      }, 15000);
      removeListeners = () => {
        retired = true;
        clearTimeout(startupTimeout);
      };

      // 2 — The document lock tracks this port's lifetime. RPC readiness also
      // has to identify the exact worker artifact and version.
      const acquired = await acquireWorkerPort({
        sharedWorkerUrl,
        name,
        signal,
        onError: lost,
        diagnostics: startup,
      });
      releasePort = acquired.close;
      if (disposed || signedOut || generation !== current || broken) {
        acquired.close();
        return;
      }
      const { port, artifactUrl } = acquired;
      const connection = newMessagePortRpcSession<ServiceSharedWorkerApi>(
        port,
        undefined,
        { onSendError: publicRpcError },
      );
      api = connection;
      connection.onRpcBroken(lost);
      startup.step('rpc.ready');
      const workerReady = await awaitConnectionStep(
        connection.ready().catch(restoreRpcError),
        signal,
      );
      startup.complete('rpc.ready');
      startup.step('worker.validate');
      assertWorkerArtifact(artifactUrl, workerReady);
      if (workerReady.version !== sharedWorkerVersion) {
        throw makeZerospinError({ code: 'node-worker-version-mismatch' });
      }
      startup.complete('worker.validate');
      // The ready worker owns authentication and socket deadlines during attachment.
      clearTimeout(startupTimeout);

      // 3 — Keep old journal entries with their original producer across a clean.
      recoveryCallback = new RpcStub(async (error: IZerospinErrorJson) => {
        if (disposed || signedOut || generation !== current || broken) {
          return;
        }
        if (error.code === 'node-development-history-replaced') {
          // Fence this tab's old deliveries before discarding its in-memory view. The old
          // journal remains scoped to its producer, and other tabs can reattach independently.
          const retiredGeneration = ++generation;
          attachmentAvailable = false;
          nodeEpoch = undefined;
          nodeGeneration += 1;
          ready.resolve();
          await replica.reset({ preservePending: false });
          if (disposed || signedOut || generation !== retiredGeneration) {
            return;
          }
          opening = null;
          void open(true).catch(() => undefined);
          return;
        }
        replica.recoveryWarning({ error });
      });
      // Only a Window can remove tab journals left by a missed retirement notice.
      const openingGeneration =
        storageGeneration ??
        (await awaitConnectionStep(
          serviceSessionDiscovery.generation(serviceStorageLock(routingKey)),
          signal,
        ));
      const journal = makeServiceTabJournal({
        request,
        userId,
        boundClaims: verifiedClaims,
        isCurrent: () =>
          !disposed &&
          !signedOut &&
          generation === current &&
          !broken &&
          !signal.aborted,
      });
      startup.step('node.attachment');
      const attached = await awaitConnectionStep(
        connection
          .attach(
            {
              userId,
              revision,
              offline,
              storageGeneration: openingGeneration,
              request,
              ...(verifiedClaims === undefined
                ? {}
                : { boundClaims: verifiedClaims }),
              retryConnection: retryAttachment,
              newSessionAttempt,
            },
            admission,
            recoveryCallback,
            journal.reader,
          )
          .catch(restoreRpcError),
        signal,
      ).finally(() => journal.reader[Symbol.dispose]());
      startup.complete('node.attachment');
      startup.step('replica.delivery');
      if (disposed || signedOut || generation !== current || broken) {
        attached[Symbol.dispose]();
        return;
      }
      node = attached;
      attachingSharedWorker = false;

      // 4 — Capture the delivery epoch across identity validation. Only a view
      // for this login and the current generation can make the replica usable.
      const active = () =>
        !disposed &&
        !signedOut &&
        generation === current &&
        !broken &&
        !retired &&
        !signal.aborted;
      const recovered = journal.snapshot(selectedKey, nodeEpoch);
      if (
        storageGeneration !== undefined &&
        storageGeneration !== recovered.storageGeneration
      ) {
        throw makeZerospinError('session-access-revoked');
      }
      selectedKey = recovered.sessionKey;
      storageGeneration = recovered.storageGeneration;
      const publish = (deliver: () => void) =>
        serviceSessionDiscovery.publish(
          revision,
          recovered.storageGeneration,
          recovered.sessionKey,
          deliver,
        );
      nodeEpoch = recovered.nodeId;
      const receive = new RpcStub<IServiceBrowserSink>({
        reset: async options => {
          if (!active() || options.generation <= minimumDeliveryGeneration) {
            return;
          }
          attachmentAvailable = false;
          replacementAnnounced = true;
          minimumDeliveryGeneration = options.generation;
          nodeGeneration += 1;
          awaitingReplacementReady = true;
          await replica.reset(options);
        },
        view: async delivery => {
          const currentDelivery = () =>
            active() && delivery.generation >= minimumDeliveryGeneration;
          if (!currentDelivery()) return;
          let gap = false;
          try {
            const definition = await makeServiceNodeDefinition(
              request,
              delivery.identity.claims,
            );
            if (!isEqual(delivery.identity, definition.identity)) {
              throw makeZerospinError('node-authentication-identity-mismatch');
            }
            assertSessionClaims(boundClaims, delivery.identity.claims);
            const key = await sessionKey(definition.identity);
            await publish(() => {
              if (!currentDelivery()) return;
              if (selectedKey !== key) {
                throw makeZerospinError(
                  'node-authentication-identity-mismatch',
                );
              }
              verifiedClaims = definition.identity.claims;
              if (lifetime === null) {
                lifetime = new AbortController();
                void navigator.locks
                  .request(
                    `${makeServiceNodeNamespace(key)}:lifetime`,
                    { mode: 'shared', signal: lifetime.signal },
                    () => {
                      namespaceLost = true;
                      if (
                        !disposed &&
                        !signedOut &&
                        generation === current &&
                        !broken &&
                        !retired &&
                        !signal.aborted
                      ) {
                        startup.fail({ reason: 'namespace-lost' });
                      }
                      lost();
                    },
                  )
                  .catch(() => undefined);
              }
              if (
                !replacementAnnounced &&
                nodeEpoch !== undefined &&
                nodeEpoch !== delivery.metadata.nodeId
              ) {
                const error = makeZerospinError('node-epoch-changed');
                startup.fail({ reason: 'exception', error });
                onProtocolFailure(error);
                throw error;
              }
              nodeEpoch = delivery.metadata.nodeId;
              if (replica.view(delivery) === 'gap') {
                gap = true;
                return;
              }
              replacementAnnounced = false;
              lastState = delivery.state;
              if (
                awaitingReplacementReady &&
                delivery.state.synchronization === 'online' &&
                !delivery.state.blockedWork
              ) {
                awaitingReplacementReady = false;
                attachmentAvailable = true;
                replica.attachmentReady();
              }
              ready.resolve();
            });
            return gap ? 'gap' : undefined;
          } catch (error) {
            if (!currentDelivery()) return;
            startup.fail({ reason: 'exception', error });
            onProtocolFailure(error);
            ready.reject(error);
            lost();
            throw error;
          }
        },
        state: async received => {
          if (!active() || received.authentication !== 'signed-out') return;
          signedOut = true;
          attachmentAvailable = false;
          lastState = received;
          replica.state(received);
        },
        failed: async () => {
          if (!active()) return;
          const error = makeZerospinError('node-subscription-failed');
          onProtocolFailure(error);
          ready.reject(error);
          lost();
        },
      });
      replica.beginAttachment();
      callback = receive;
      await awaitConnectionStep(
        attached
          .subscribe(
            {
              sessionId,
              pendingCommands: replica.pendingCommands(recovered),
            },
            receive,
          )
          .catch(restoreRpcError),
        signal,
      );
      await awaitConnectionStep(ready.promise, signal);
      if (disposed || signedOut || generation !== current || broken) return;
      clearTimeout(startupTimeout);
      await publish(() => {
        if (
          !awaitingReplacementReady &&
          !disposed &&
          !signedOut &&
          generation === current &&
          !broken
        ) {
          attachmentAvailable = true;
          replica.attachmentReady();
        }
      });
      startup.complete('replica.delivery');
      startup.step('connection.active');
    })().then(
      () => releaseRetiredWorker?.(),
      error => {
        try {
          releaseRetiredWorker?.();
        } catch {
          // The failed successor attachment owns the first failure.
        }
        throw error;
      },
    );

    // 5 — A late failure must never close a successor's port or withdraw its view.
    opening = work;
    void work
      .catch(error => {
        if (disposed || generation !== current) return;
        try {
          closeConnection();
        } catch {
          // The originating error owns this failed connection.
        }
        const code =
          error instanceof Error && 'code' in error ? String(error.code) : null;
        if (code === 'node-signed-out') signedOut = true;
        if (
          code === 'node-authentication-cancelled' &&
          !disposed &&
          !signal.aborted
        ) {
          namespaceLost = true;
        }
        if (code === 'node-synchronization-blocked') {
          void withConnectedUserRevision(revision, () => {
            if (!disposed && generation === current && lastState !== null) {
              replica.state(lastState);
            }
          }).catch(() => undefined);
          return;
        }
        if (
          code !== null &&
          [
            'node-tab-detached',
            'node-authentication-cancelled',
            'node-signed-out',
          ].includes(code)
        ) {
          return;
        }
        if (!signal.aborted && !signedOut) {
          startup.fail({ reason: 'exception', error });
        }
        const authenticationRejected =
          (error instanceof Error &&
            'status' in error &&
            Schema.is(AuthenticationRejectedHttpStatusSchema)(error.status)) ||
          [
            'node-authentication-rejected',
            'authentication-credentials-invalid',
            'admission-credentials-required',
            'node-authentication-identity-mismatch',
            'session-claims-mismatch',
          ].includes(String(code));
        const persistenceFailed = code?.startsWith('node-storage-') === true;
        if (
          !attachingSharedWorker &&
          !authenticationRejected &&
          !persistenceFailed &&
          isBrowserOffline()
        ) {
          return;
        }
        if (
          attachingSharedWorker &&
          !authenticationRejected &&
          !persistenceFailed
        ) {
          replica.connectionFailed({ error });
        } else {
          onProtocolFailure(error);
        }
        replica.state({
          localAvailability: persistenceFailed
            ? 'failed'
            : attachingSharedWorker
              ? 'unavailable'
              : 'available',
          authentication: authenticationRejected ? 'rejected' : 'unavailable',
          synchronization: 'blocked',
          blockedWork: true,
          failure: encodeNodeFailure('node-connection-failed', error),
          admissionRejection: null,
        });
      })
      .finally(() => {
        if (opening === work) opening = null;
      })
      .catch(() => undefined);
    return work;
  };
  const resume = () => {
    if (
      signedOut ||
      namespaceLost ||
      lastState?.admissionRejection != null ||
      lastState?.authentication === 'signed-out'
    ) {
      return;
    }
    if (!disposed && document.visibilityState !== 'hidden') {
      const renewing = node !== null;
      void (
        node === null
          ? open()
          : offline
            ? Promise.resolve()
            : node.resume().catch(restoreRpcError)
      ).catch(error => {
        const code =
          error instanceof Error && 'code' in error ? error.code : null;
        if (code === 'node-signed-out') signedOut = true;
        if (
          code === 'node-authentication-cancelled' &&
          !disposed &&
          !signal.aborted
        ) {
          namespaceLost = true;
        }
        if (
          disposed ||
          code === 'node-signed-out' ||
          code === 'node-tab-detached' ||
          code === 'node-authentication-cancelled' ||
          code === 'session-access-unavailable' ||
          (renewing &&
            (code === 'session-access-expired' || isRenewalUnavailable(code)))
        ) {
          return;
        }
        if (!isBrowserOffline()) onProtocolFailure(error);
      });
    }
  };
  const dispose = () => {
    if (disposal !== null) return disposal;
    const completion = Promise.withResolvers<void>();
    disposal = completion.promise;
    disposed = true;
    generation += 1;
    window.removeEventListener('online', resume);
    window.removeEventListener('pageshow', resume);
    window.removeEventListener('focus', resume);
    document.removeEventListener('visibilitychange', resume);
    signal.removeEventListener('abort', abort);
    void (async () => {
      let first: unknown;
      // Keep the port and its credential callback alive until the individual check settles.
      if (node !== null) {
        await awaitConnectionStep(
          node.dispose(),
          AbortSignal.timeout(6000),
        ).catch(() => undefined);
      }
      unsubscribeRetirement?.();
      openingController?.abort();

      try {
        closeConnection();
      } catch (error) {
        first = error;
      }
      try {
        admission?.[Symbol.dispose]();
      } catch (error) {
        first ??= error;
      }
      await opening?.catch(() => undefined);
      if (first !== undefined) {
        throw ensureZerospinError({
          code: 'node-connection-release-failed',
          error: first,
        });
      }
    })().then(completion.resolve, completion.reject);
    return disposal;
  };
  const abort = () => {
    void dispose().catch(() => undefined);
  };
  const connection = {
    async readSubmissions(request: ISubmissionRequest) {
      const attached = node;
      if (!attached || disposed) throw makeZerospinError('node-tab-detached');
      const rows = await attached
        .readSubmissions(request)
        .catch(restoreRpcError);
      if (disposed || attached !== node) {
        throw makeZerospinError('node-tab-detached');
      }
      return rows;
    },
    journalIdentityKey: () =>
      !disposed && selectedKey && storageGeneration !== undefined
        ? serviceJournals.journalKey(selectedKey, storageGeneration)
        : undefined,
    stagedCommandAttachment: (
      expectedNodeId: string,
    ): ReturnType<IServiceReplicaConnection['stagedCommandAttachment']> => {
      if (
        disposed ||
        !attachmentAvailable ||
        node === null ||
        nodeEpoch !== expectedNodeId
      ) {
        return null;
      }
      const attached = node;
      const attachedGeneration = generation;
      const attachedNodeGeneration = nodeGeneration;
      return {
        subscriber: () => attached.getStagedCommandSubscriber(expectedNodeId),
        isCurrent: () =>
          !disposed &&
          attachmentAvailable &&
          node === attached &&
          generation === attachedGeneration &&
          nodeGeneration === attachedNodeGeneration &&
          nodeEpoch === expectedNodeId,
      };
    },
    start: (receiving: IServiceReplica) =>
      Effect.gen(function* () {
        if (firstStart !== null) {
          const pending = firstStart;
          yield* Effect.tryPromise({
            try: () => pending,
            catch: cause => {
              if (isZerospinError(cause)) return cause;
              throw cause;
            },
          });
          return;
        }
        if (disposed || signal.aborted) {
          return yield* makeZerospinError('node-tab-detached');
        }
        replica = receiving;
        unsubscribeRetirement = serviceJournals.subscribe(notice => {
          serviceJournals.clear(notice);
          if (
            !disposed &&
            storageGeneration !== undefined &&
            notice.generation >= storageGeneration &&
            selectedKey &&
            notice.keys.includes(selectedKey)
          ) {
            attachmentAvailable = false;
            onProtocolFailure(makeZerospinError('session-access-revoked'));
          }
        });
        yield* Effect.addFinalizer(() => Effect.promise(dispose));
        admission = new RpcStub<() => Promise<ICredentialsAdmission>>(
          async () => admissionValue(await getAdmission()),
        );
        signal.addEventListener('abort', abort, { once: true });
        if (!offline) window.addEventListener('online', resume);
        window.addEventListener('pageshow', resume);
        window.addEventListener('focus', resume);
        document.addEventListener('visibilitychange', resume);
        const ready = open();
        firstStart = ready;
        const awaitReady = Effect.tryPromise({
          try: () => ready,
          catch: cause => {
            if (isZerospinError(cause)) return cause;
            throw cause;
          },
        });
        yield* awaitReady;
      }),
  };
  return connection;
}
