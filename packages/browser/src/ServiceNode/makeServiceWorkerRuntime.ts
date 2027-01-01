import type { ISqliteClient } from '@zerospin/core/drizzle/types';
import { sessionKey } from '@zerospin/core/Node/sessionKey';
import { hasServiceNodeCheckpoint } from '@zerospin/core/ServiceNode/hasServiceNodeCheckpoint';
import { ServiceNode } from '@zerospin/core/ServiceNode/ServiceNode';
import type { IServiceSessionDefinition } from '@zerospin/core/serviceSession/types';
import {
  encodeError,
  isZerospinError,
  makeZerospinError,
  prettyUnknownFailure,
  type IZerospinErrorJson,
} from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';

import type { ICredentialsAdmission } from '../browserSession/types.ts';
import { withConnectedUserRevision } from '../connectedUser.ts';
import { awaitConnectionStep } from '../Node/awaitConnectionStep.ts';
import { BrowserRpc } from '../Node/BrowserRpc.ts';
import { closeNodeStorageOwner } from '../Node/closeNodeStorageOwner.ts';
import { makeNodeAttachment } from '../Node/makeNodeAttachment.ts';
import { makeNodeAuthentication } from '../Node/makeNodeAuthentication.ts';
import { NodePreparationTimeoutError } from '../Node/NodeErrors.ts';
import {
  openServiceNodeExecution,
  type INodeExecution,
} from '../Node/nodeExecution.ts';
import { isSessionDenial } from '../Node/nodeRetirement.ts';
import {
  nodeAttachmentFailure,
  nodeRpcErrorFor,
  snapshotFailureCodes,
} from '../Node/nodeRpcErrorFor.ts';
import { openActorSocket } from '../Node/openActorSocket.ts';
import type { openWaSqliteNodeStorage } from '../Node/openWaSqliteNodeStorage.ts';
import {
  isLocalNodeEndpoint,
  localDevelopmentHistory,
} from '../Node/selectDevelopmentStorage.ts';
import { shouldResetConnectedNode } from '../Node/shouldResetConnectedNode.ts';
import { waitForDevelopmentSystem } from '../Node/waitForDevelopmentSystem.ts';

import { makeServiceNodeDefinition } from './makeServiceNodeDefinition.ts';
import {
  recoverServiceTabJournal,
  type IServiceTabJournal,
} from './recoverServiceTabJournal.ts';
import { ServiceBrowserSessionApi } from './ServiceBrowserSessionApi.ts';
import { serviceNodeNetwork } from './serviceNodeNetwork.ts';
import { ServiceNodeSynchronization } from './ServiceNodeSynchronization.ts';
import { serviceSessionDiscovery } from './serviceSessionDiscovery.ts';
import {
  type IServiceNodeAdmission,
  type IServiceNodeAuthentication,
  type IServiceNodeResolution,
  type IVerifiedServiceAdmission,
} from './verifiedServiceAdmission.ts';

const attachmentFailure = nodeRpcErrorFor([
  'node-session-definition-mismatch',
  'node-definition-session-mismatch',
  'node-attachment-identity-mismatch',
  'node-authentication-cancelled',
  'node-discovery-blocked',
  'node-discovery-incomplete',
  'node-storage-reset-required',
  'node-storage-identity-mismatch',
  'node-storage-incomplete',
  'node-storage-missing',
  'node-authentication-identity-mismatch',
  'node-authentication-rejected',
  'node-authentication-unavailable',
  'node-credentials-timeout',
  'node-local-preparation-timeout',
  'node-backend-timeout',
  'node-backend-unreachable',
  'node-signed-out',
  'node-baseline-missing',
  'node-baseline-already-initialized',
  'node-baseline-checkpoint-invalid',
  ...snapshotFailureCodes,
]);
/** The portable owner keeps the native storage gate, identity fencing, and real admission/synchronization pipeline. */
export function makeServiceWorkerRuntime(props: {
  sessionKey: string;
  storageGeneration: number;
  storageScope: string;
  onAccessDenied: (
    producerGeneration: number,
    isCurrent?: () => boolean,
  ) => Promise<void>;
  openMemory?: () => Promise<ISqliteClient>;
  execution: INodeExecution<IServiceSessionDefinition>;
  ownership: Promise<void>;
  openStorage(props: {
    create: boolean;
    recreate?: boolean;
    developmentStorageId?: string | null | undefined;
    signal: AbortSignal;
    onCleanupFailure(error: unknown): void;
  }): ReturnType<typeof openWaSqliteNodeStorage>;
}) {
  const {
    sessionKey: storageSessionKey,
    storageScope,
    storageGeneration,
    onAccessDenied,
    ownership,
    openStorage,
    execution: inputExecution,
    openMemory,
  } = props;
  let owner:
    | {
        node: ServiceNode;
        authentication: IServiceNodeAuthentication;
        synchronization: ServiceNodeSynchronization;
        recover(failure: unknown): Promise<boolean>;
        close(): Promise<void>;
      }
    | undefined;
  let serial: Promise<unknown> = Promise.resolve();
  let generation = 0;
  let closing = false;
  let closed: Promise<void> | undefined;
  const lifetime = new AbortController();
  const cleanupFailures: unknown[] = [];
  const preparing = new Set<Promise<unknown>>();
  let openedStorageId: string | null = null;
  let recoveryAttempted = false;
  let attaching = 0;
  let recovery: Promise<boolean> | undefined;
  let recoveringSynchronization = false;
  let lossWarningPending = false;
  const recoveryNotices = new Set<
    (error: IZerospinErrorJson) => Promise<void>
  >();
  const replacementNotices = new Set<
    (error: IZerospinErrorJson) => Promise<void>
  >();
  const notifyRecovery = () => {
    if (!lossWarningPending) return;
    lossWarningPending = false;
    const warning = Effect.runSync(
      encodeError(makeZerospinError('node-recovery-work-unconfirmed')),
    );
    for (const notify of recoveryNotices) {
      // A frozen tab cannot delay a healthy owner's readiness.
      void Promise.resolve()
        .then(() => notify(warning))
        .catch(() => undefined);
    }
  };
  let onlineAttachments = 0;
  const attachments = new Map<object, () => void>();
  const publishedApis = new Set<ServiceBrowserSessionApi>();
  const native = {
    async prepare(
      input: IServiceNodeResolution & {
        opening: { producerGeneration: number | undefined };
        retryConnection?: true | undefined;
        newSessionAttempt?: true | undefined;
      },
      getAdmission: () => Promise<ICredentialsAdmission>,
      signal: AbortSignal,
      journalBootstrap?: IServiceTabJournal,
    ) {
      if (closing || signal.aborted) {
        throw makeZerospinError('node-tab-detached');
      }
      if (cleanupFailures.length > 0) throw cleanupFailures[0];
      const { request, definition, revision, online, retryConnection } = input;
      const { claims } = definition.identity;
      const renewal = {
        openProof: input.online ? input.verified.openProof : undefined,
      };
      if ((await sessionKey(definition.identity)) !== storageSessionKey) {
        throw makeZerospinError({
          code: 'node-attachment-identity-mismatch',
        });
      }
      await awaitConnectionStep(ownership, signal);
      const started = generation;
      let attachmentOwner: typeof owner;
      const assertCurrent = () => {
        if (attachmentOwner !== undefined && owner !== attachmentOwner) {
          throw makeZerospinError('node-development-history-replaced');
        }
        if (closing || signal.aborted || started !== generation) {
          throw makeZerospinError({ code: 'node-authentication-cancelled' });
        }
      };
      const check = async () => {
        await awaitConnectionStep(
          serviceSessionDiscovery.check(
            storageSessionKey,
            revision,
            !online,
            storageGeneration,
          ),
          signal,
        );
        assertCurrent();
      };
      await check();
      let recoveredDuringPreparation = recovery !== undefined;
      if (recovery !== undefined) {
        input.opening.producerGeneration = undefined;
        await awaitConnectionStep(recovery, signal);
        input.opening.producerGeneration =
          await serviceSessionDiscovery.producerGeneration(storageScope);
      }
      assertCurrent();
      const historyProof = input.online
        ? input.verified.developmentHistory
        : undefined;
      const selectedStorage = await serviceSessionDiscovery.resolveDatabase(
        storageScope,
        storageSessionKey,
        revision,
        online,
        historyProof,
        input.opening,
      );
      if (
        input.online &&
        (owner?.node.status().synchronization !== 'online' ||
          (selectedStorage?.storageId ?? null) !== openedStorageId)
      ) {
        input.verified.readySocket = await openActorSocket(
          request.apiUrl,
          'ws-service-session-commands',
          async () => {
            const refreshed = await BrowserRpc.run(
              serviceNodeNetwork(request, input.verified).ticketProgram(),
            );
            if (
              localDevelopmentHistory(request.apiUrl, refreshed)?.id !==
              historyProof?.id
            ) {
              throw makeZerospinError('node-development-history-replaced');
            }
            return refreshed.ticket;
          },
          signal,
          input.ticket,
        );
      }
      await check();
      if (owner === undefined) {
        openedStorageId = selectedStorage?.storageId ?? null;
        const execution = await openServiceNodeExecution(
          inputExecution,
          definition,
          openMemory,
          signal,
          error => cleanupFailures.push(error),
        );
        let opened: Awaited<ReturnType<typeof openStorage>>;
        try {
          opened = await openStorage({
            create: online,
            developmentStorageId: openedStorageId,
            signal,
            onCleanupFailure: error => cleanupFailures.push(error),
          });
        } catch (error) {
          await execution.close().catch(cleanupError => {
            cleanupFailures.push(cleanupError);
          });
          if (
            isZerospinError(error) &&
            !('scope' in error) &&
            !shouldResetConnectedNode({ failure: error, attempted: false })
          ) {
            throw error;
          }
          // A failed open has not established a supported format; it cannot authorize recreation.
          throw makeZerospinError({
            code: 'node-storage-upgrade-invalid',
            cause: prettyUnknownFailure(error),
          });
        }
        const storage = {
          ...opened,
          close: () =>
            closeNodeStorageOwner({
              runtime: { dispose: execution.close },
              storage: opened,
            }),
        };
        let openingNode: ServiceNode | undefined;
        try {
          if (closing || signal.aborted) {
            throw makeZerospinError('node-tab-detached');
          }
          const node = new ServiceNode(
            storage.db,
            definition,
            execution.view,
            inputExecution.sessionDefinition,
          );
          openingNode = node;
          await awaitConnectionStep(
            node.initializePagedStorage(online),
            signal,
          );
          assertCurrent();
          const authentication = makeNodeAuthentication<
            IServiceNodeAdmission,
            IVerifiedServiceAdmission
          >({
            identity: definition.identity,
            verify: async ({ admission, renewal }, signal) => {
              try {
                let timer: ReturnType<typeof setTimeout> | undefined;
                await Promise.race([
                  serviceSessionDiscovery.check(
                    storageSessionKey,
                    revision,
                    false,
                    storageGeneration,
                  ),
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
                if (signal.aborted) {
                  throw makeZerospinError('node-authentication-cancelled');
                }
                const ticket = await BrowserRpc.run(
                  serviceNodeNetwork(request, {
                    admission,
                    boundClaims: claims,
                    openProof: renewal.openProof,
                  }).ticketProgram(),
                );
                if (signal.aborted) {
                  throw makeZerospinError({
                    code: 'node-authentication-cancelled',
                  });
                }
                const verified = await makeServiceNodeDefinition(
                  request,
                  ticket.claims,
                );
                if (signal.aborted) {
                  throw makeZerospinError('node-authentication-cancelled');
                }
                renewal.openProof = ticket.openProof;
                return {
                  status: 'verified',
                  value: {
                    admission,
                    identity: verified.identity,
                    openProof: renewal.openProof,
                    ticket: ticket.ticket,
                    developmentHistory: localDevelopmentHistory(
                      request.apiUrl,
                      ticket,
                    ),
                    environment: ticket.environment,
                  },
                };
              } catch (error) {
                if (isSessionDenial(error)) {
                  return { status: 'denied', error };
                }
                return { status: 'failed', error };
              }
            },
          });
          const prepareAccessRevocation = async () => {
            // Bind the decision before asking the Actor. Another identity with
            // the same user and routing reference may repair while we wait.
            const checkedProducerGeneration =
              await serviceSessionDiscovery.producerGeneration(storageScope);
            return () => {
              // Retirement must drain this owner's lease before deleting storage.
              if (!closing && owner?.node === node) {
                void onAccessDenied(checkedProducerGeneration).catch(
                  () => undefined,
                );
              }
            };
          };
          const recoverConnectedNode = async (
            failure: unknown,
          ): Promise<boolean> => {
            const missingProducer =
              isZerospinError(failure) &&
              (failure.code === 'node-producer-not-registered' ||
                failure.code === 'node-development-history-replaced' ||
                failure.code === 'node-development-registration-stale');
            if (recoveringSynchronization || onlineAttachments === 0) {
              return false;
            }
            if (recovery !== undefined) return recovery;
            if (
              !shouldResetConnectedNode({
                failure,
                attempted: recoveryAttempted && !missingProducer,
              })
            ) {
              return false;
            }
            recoveryAttempted = true;
            const recoveryGeneration = generation;
            const assertRecovering = () => {
              if (
                closing ||
                lifetime.signal.aborted ||
                recoveryGeneration !== generation ||
                onlineAttachments === 0 ||
                owner?.node !== node
              ) {
                throw makeZerospinError('node-authentication-cancelled');
              }
            };

            /*
             * Repair a live ServiceNode while its owner still holds the namespace lease.
             * 1. Stop delivery and obtain fresh proof for the same identity.
             * 2. Distinguish a verified history replacement from a missing producer.
             * 3. Fence attachments and page resources and outcomes for the retained producer.
             * 4. Resume publication after the atomic install.
             */
            let retireDeniedNode: (() => void) | undefined;
            const recover = async () => {
              // 1 — Invalidate old socket callbacks before accepting another snapshot.
              assertRecovering();
              console.info(
                'Connected Node recovery: synchronization repair started',
                failure,
              );
              await synchronization.stop();
              assertRecovering();

              await awaitConnectionStep(
                serviceSessionDiscovery.check(
                  storageSessionKey,
                  revision,
                  false,
                  storageGeneration,
                ),
                lifetime.signal,
              );
              retireDeniedNode = await prepareAccessRevocation();
              // stop() revokes the retired authentication round; rearm only this fixed identity for fresh proof.
              await authentication.resume(definition.identity);
              const authenticated = await waitForDevelopmentSystem(
                request.apiUrl,
                lifetime.signal,
                () => {
                  assertRecovering();
                  return authentication.authenticate();
                },
                { verifiedHistoryId: selectedStorage?.id },
              );
              const selected = await serviceSessionDiscovery.resolveDatabase(
                storageScope,
                storageSessionKey,
                revision,
                true,
                authenticated.developmentHistory,
              );

              // 2 — A verified local clean opens a separate file. Missing registration
              // alone cannot authorize abandoning the queued originals.
              const nextStorageId = selected?.storageId ?? null;
              if (nextStorageId !== openedStorageId) {
                // Discovery has committed the successor. No read from the old SQLite file is needed.
                assertRecovering();
                const retired = owner;
                if (!retired) throw makeZerospinError('node-tab-detached');
                owner = undefined;
                try {
                  await retired.close();
                } catch (error) {
                  cleanupFailures.push(error);
                  throw error;
                }
                lossWarningPending = true;
                const replacement = Effect.runSync(
                  encodeError(
                    makeZerospinError('node-development-history-replaced'),
                  ),
                );
                for (const notify of replacementNotices) {
                  void Promise.resolve()
                    .then(() => notify(replacement))
                    .catch(() => undefined);
                }
                replacementNotices.clear();
                return true;
              }
              if (missingProducer) throw failure;

              // 3 — Revoke in-flight views and await the attached replicas before repair.
              const releaseReset = await node.prepareReset(
                lifetime.signal,
                true,
              );
              try {
                await node.requireFreshConfirmedView(() => {
                  assertRecovering();
                  return true;
                });
                await synchronization.enable();
                recoveringSynchronization = true;
                try {
                  await synchronization.resume(authenticated);
                } finally {
                  recoveringSynchronization = false;
                }
                assertRecovering();
                if (node.status().blockedWork) throw failure;
                await releaseReset(true);
                console.info('Connected Node recovery: ready');
                notifyRecovery();
                return true;
              } finally {
                await releaseReset();
              }
            };
            const work = waitForDevelopmentSystem(
              request.apiUrl,
              lifetime.signal,
              recover,
              { retrySessionAccess: publishedApis.size > 0 },
            );
            recovery = work;
            try {
              return await work;
            } catch (error) {
              if (isSessionDenial(error)) {
                retireDeniedNode?.();
              }
              console.error(
                'Connected Node recovery exhausted',
                failure,
                error,
              );
              throw error;
            } finally {
              if (recovery === work) recovery = undefined;
            }
          };
          const checkSynchronizationHistory = async (
            verified: IVerifiedServiceAdmission,
          ) => {
            const selected = await serviceSessionDiscovery.resolveDatabase(
              storageScope,
              storageSessionKey,
              revision,
              true,
              verified.developmentHistory,
            );
            if ((selected?.storageId ?? null) !== openedStorageId) {
              throw makeZerospinError('node-development-history-replaced');
            }
          };
          const synchronization: ServiceNodeSynchronization =
            new ServiceNodeSynchronization(
              node,
              request,
              authentication,
              send => withConnectedUserRevision(revision, send),
              recoverConnectedNode,
              checkSynchronizationHistory,
              prepareAccessRevocation,
            );
          let recoveryScheduled = false;
          node.setConnectedRecoveryHandler(failure => {
            if (
              recovery !== undefined ||
              recoveringSynchronization ||
              recoveryScheduled
            ) {
              return true;
            }
            if (
              !shouldResetConnectedNode({
                failure,
                attempted: recoveryAttempted,
              })
            ) {
              return false;
            }
            recoveryScheduled = true;
            queueMicrotask(() => {
              recoveryScheduled = false;
              void recoverConnectedNode(failure).then(
                recovered => {
                  if (!recovered) node.failConnectedRecovery(failure);
                },
                error => node.failConnectedRecovery(error),
              );
            });
            return true;
          });
          owner = {
            recover: recoverConnectedNode,
            node,
            authentication,
            synchronization,
            close: (() => {
              let closed: Promise<void> | undefined;
              return () =>
                (closed ??= closeNodeStorageOwner({
                  synchronization,
                  node,
                  storage,
                }));
            })(),
          };
        } catch (error) {
          await closeNodeStorageOwner({
            ...(openingNode === undefined ? {} : { node: openingNode }),
            storage,
          }).catch(cleanupError => {
            cleanupFailures.push(cleanupError);
          });
          throw error;
        }
      }
      const current = owner;
      attachmentOwner = current;
      const authenticate = async () => {
        // The post-repair decision belongs to the new producer, not the original open.
        input.opening.producerGeneration =
          await serviceSessionDiscovery.producerGeneration(storageScope);
        return current.authentication.authenticateFresh(signal);
      };
      const recover = (failure: unknown) => {
        input.opening.producerGeneration = undefined;
        return current.recover(failure);
      };
      const readAttachedSnapshot = async () => {
        try {
          return await current.node.snapshot({ authoritative: true });
        } catch (failure) {
          if (!(await recover(failure))) throw failure;
          assertCurrent();
          recoveredDuringPreparation = true;
          return current.node.snapshot({ authoritative: true });
        }
      };
      let prepared = false;
      if (online) onlineAttachments += 1;
      const attachment = makeNodeAttachment({
        checkSelection: check,
        isCurrent: () =>
          owner === current &&
          !closing &&
          !signal.aborted &&
          started === generation,
        onDetach: () => {
          attachments.delete(attachment);
          if (online) onlineAttachments -= 1;
          if (onlineAttachments === 0) {
            void current.synchronization.stop().catch(() => undefined);
          }
        },
      });
      let published: ServiceBrowserSessionApi | undefined;
      const detach = attachment.dispose;
      const abortAttachment = () => {
        try {
          if (published && !closing) published[Symbol.dispose]();
          else detach();
        } catch (error) {
          cleanupFailures.push(error);
        }
      };
      signal.addEventListener('abort', abortAttachment, { once: true });
      attachment.own(() =>
        signal.removeEventListener('abort', abortAttachment),
      );
      try {
        await check();
        // Old attachments stay revoked after logout, even if another tab signs back in.
        if (online) {
          attachment.own(
            current.authentication.register(attachment, async () => {
              if (closing || signal.aborted || started !== generation) {
                throw makeZerospinError({ code: 'node-signed-out' });
              }
              return { admission: await getAdmission(), renewal };
            }),
          );
        }
        attachments.set(attachment, detach);
        let verified: IVerifiedServiceAdmission | undefined;
        if (online) {
          await awaitConnectionStep(
            current.authentication.resume(definition.identity),
            signal,
          );
          verified = recoveredDuringPreparation
            ? await awaitConnectionStep(authenticate(), signal)
            : input.verified;
          recoveredDuringPreparation = false;
          await check();
          if ((selectedStorage?.storageId ?? null) !== openedStorageId) {
            await recover(
              makeZerospinError('node-development-history-replaced'),
            );
            assertCurrent();
            verified = await awaitConnectionStep(authenticate(), signal);
          }
          const blocked = current.node.status();
          if (
            blocked.blockedWork &&
            blocked.failure !== null &&
            shouldResetConnectedNode({
              failure: makeZerospinError(blocked.failure),
              attempted: recoveryAttempted,
            })
          ) {
            if (await recover(makeZerospinError(blocked.failure))) {
              assertCurrent();
              verified = await awaitConnectionStep(authenticate(), signal);
            }
          }
          if (retryConnection && current.node.status().blockedWork) {
            current.node.assertConnectionRetryable();
            await awaitConnectionStep(current.synchronization.stop(), signal);
            await check();
            current.node.retryConnection();
            await awaitConnectionStep(
              current.authentication.resume(verified.identity),
              signal,
            );
          }
          verified ??= await awaitConnectionStep(authenticate(), signal);
          await awaitConnectionStep(
            current.node.authenticated(
              verified.identity,
              () => !closing && !signal.aborted && started === generation,
            ),
            signal,
          );
          const snapshot = await readAttachedSnapshot();
          if (recoveredDuringPreparation) {
            verified = await awaitConnectionStep(authenticate(), signal);
            recoveredDuringPreparation = false;
            await check();
          }
          if (
            verified.environment === 'dev' &&
            isLocalNodeEndpoint(request.apiUrl)
          ) {
            const canCreateRegistration =
              !hasServiceNodeCheckpoint(snapshot.metadata) &&
              snapshot.nodeIndex === 0 &&
              snapshot.pushIndex === 0;
            const registration = await awaitConnectionStep(
              serviceNodeNetwork(request, verified).register(
                snapshot.metadata.nodeId,
                canCreateRegistration,
                verified.developmentHistory?.id,
              ),
              signal,
            );
            if (registration === 'missing') {
              if (
                !(await recover(
                  makeZerospinError('node-producer-not-registered'),
                ))
              ) {
                throw makeZerospinError('node-producer-not-registered');
              }
              assertCurrent();
              verified = await awaitConnectionStep(authenticate(), signal);
            }
          }
          await check();
        } else if (onlineAttachments === 0) {
          await awaitConnectionStep(current.synchronization.stop(), signal);
        }
        await check();
        if (recovery !== undefined) {
          await awaitConnectionStep(recovery, signal);
          verified = undefined;
        }
        await check();
        assertCurrent();
        if (online) await current.synchronization.enable();
        assertCurrent();
        // A joining attachment can see another socket's result. Only that attempt
        // knows which producer the Actor checked.
        input.opening.producerGeneration = undefined;
        const synchronize = Effect.gen(function* () {
          let admission = verified;
          const joining = recovery;
          if (joining !== undefined) {
            yield* Effect.tryPromise({
              try: () => awaitConnectionStep(joining, signal),
              catch: attachmentFailure,
            });
            admission = undefined;
          }
          assertCurrent();
          if (online) {
            yield* current.synchronization.resumeProgram(admission).pipe(
              Effect.catch(error => {
                const joining = recovery;
                if (
                  !isZerospinError(error) ||
                  error.code !== 'node-signed-out' ||
                  joining === undefined
                ) {
                  return Effect.fail(error);
                }
                return Effect.tryPromise({
                  try: () => awaitConnectionStep(joining, signal),
                  catch: attachmentFailure,
                }).pipe(
                  Effect.flatMap(() => {
                    assertCurrent();
                    return current.synchronization.resumeProgram();
                  }),
                );
              }),
            );
          }
        });
        const publish = async (releaseStartup: () => void) => {
          if (recovery !== undefined) {
            await awaitConnectionStep(recovery, signal);
          }
          await check();
          if (online) {
            await serviceSessionDiscovery.remember(
              request,
              claims,
              revision,
              verified?.developmentHistory ?? historyProof,
              storageGeneration,
            );
          }
          await check();
          while (recovery !== undefined) {
            await awaitConnectionStep(recovery, signal);
          }
          assertCurrent();
          // Synchronization may replace the producer. Once startup settles, a
          // slow tab reading its journal must not hold up other attachments.
          releaseStartup();
          if (journalBootstrap !== undefined) {
            const { metadata } = await awaitConnectionStep(
              current.node.synchronizationProgress(),
              signal,
            );
            await recoverServiceTabJournal({
              storageGeneration,
              node: current.node,
              synchronization: current.synchronization,
              nodeId: metadata.nodeId,
              claims: definition.identity.claims,
              journal: journalBootstrap,
              checkSelection: check,
              signal,
              assertCurrent: () => {
                assertCurrent();
                if (attachment.isDetached() || recovery !== undefined) {
                  throw makeZerospinError('node-tab-detached');
                }
              },
            });
            await check();
          }
          const api = new ServiceBrowserSessionApi(
            current.node,
            current.synchronization,
            attachment,
            async lostPort => {
              const checkedProducerGeneration =
                await serviceSessionDiscovery.producerGeneration(storageScope);
              const active = () =>
                owner === current &&
                started === generation &&
                !closing &&
                !attachment.isDetached();
              if (!active()) return;
              const timeout = AbortSignal.timeout(5000);
              try {
                // Offline attachments have no provider. A live peer on this exact
                // Node can still prove access using the bound claims.
                if (!input.online) {
                  await current.authentication.authenticateFresh(timeout);
                  return;
                }
                // A lost port cannot refresh credentials. Its last authenticated proof may still work.
                const admission = lostPort
                  ? input.verified.admission
                  : await awaitConnectionStep(getAdmission(), timeout).catch(
                      () => undefined,
                    );
                if (!active() || !admission) {
                  return;
                }
                await awaitConnectionStep(
                  BrowserRpc.run(
                    serviceNodeNetwork(request, {
                      admission,
                      openProof: renewal.openProof,
                      boundClaims: claims,
                    }).ticketProgram(),
                  ),
                  timeout,
                );
              } catch (error) {
                if (active() && isSessionDenial(error)) {
                  await onAccessDenied(checkedProducerGeneration, active);
                }
              }
            },
          );
          published = api;
          publishedApis.add(api);
          attachment.own(() => publishedApis.delete(api));
          notifyRecovery();
          return api;
        };
        prepared = true;
        return { synchronize, publish, abandon: detach };
      } finally {
        if (!prepared) detach();
      }
    },
  };
  return {
    attach: (
      input: IServiceNodeResolution & {
        opening: { producerGeneration: number | undefined };
        retryConnection?: true | undefined;
        newSessionAttempt?: true | undefined;
      },
      getAdmission: () => Promise<ICredentialsAdmission>,
      recoveryNotice?: (error: IZerospinErrorJson) => Promise<void>,
      signal?: AbortSignal,
      journalBootstrap?: IServiceTabJournal,
    ) => {
      const joiningAttempt = recovery !== undefined || attaching > 0;
      if (input.newSessionAttempt && !joiningAttempt) recoveryAttempted = false;
      attaching += 1;
      if (recoveryNotice !== undefined) recoveryNotices.add(recoveryNotice);
      return Effect.gen(function* () {
        if (closing) return yield* makeZerospinError('node-tab-detached');
        const completed = Promise.withResolvers<void>();
        const attachmentLifetime = new AbortController();
        let preparingAttachment: ReturnType<typeof native.prepare> | undefined;
        let publishingAttachment: Promise<ServiceBrowserSessionApi> | undefined;
        const previous = serial;
        serial = previous.then(() => completed.promise);
        const reserve = Effect.tryPromise({
          try: effectSignal =>
            awaitConnectionStep(
              previous,
              AbortSignal.any([
                effectSignal,
                lifetime.signal,
                ...(signal === undefined ? [] : [signal]),
              ]),
            ),
          catch: attachmentFailure,
        });
        return yield* Effect.gen(function* () {
          yield* reserve;
          const prepared = yield* Effect.tryPromise({
            try: effectSignal => {
              const opening = native.prepare(
                input,
                getAdmission,
                AbortSignal.any([
                  effectSignal,
                  lifetime.signal,
                  attachmentLifetime.signal,
                  ...(signal === undefined ? [] : [signal]),
                ]),
                journalBootstrap,
              );
              preparingAttachment = opening;
              preparing.add(opening);
              void opening
                .finally(() => preparing.delete(opening))
                .catch(() => undefined);
              return opening;
            },
            catch: nodeAttachmentFailure,
          });
          return yield* prepared.synchronize.pipe(
            Effect.flatMap(() =>
              Effect.tryPromise({
                try: () =>
                  (publishingAttachment = prepared.publish(completed.resolve)),
                catch: nodeAttachmentFailure,
              }),
            ),
          );
        }).pipe(
          Effect.onExit(exit =>
            Exit.isSuccess(exit)
              ? Effect.sync(() => completed.resolve())
              : Effect.promise(async () => {
                  attachmentLifetime.abort();
                  try {
                    const prepared = await preparingAttachment?.catch(
                      () => undefined,
                    );
                    await publishingAttachment?.catch(() => undefined);
                    await prepared?.abandon();
                  } finally {
                    // Release the reservation after native storage cleanup settles.
                    completed.resolve();
                  }
                }),
          ),
        );
      }).pipe(
        Effect.tap(api =>
          Effect.sync(() => {
            if (recoveryNotice !== undefined) {
              replacementNotices.add(recoveryNotice);
            }
            api.ownAttachment(() => {
              if (recoveryNotice !== undefined) {
                recoveryNotices.delete(recoveryNotice);
                replacementNotices.delete(recoveryNotice);
              }
            });
          }),
        ),
        Effect.onExit(exit =>
          Effect.sync(() => {
            if (input.online) input.verified.readySocket?.[Symbol.dispose]();
            attaching -= 1;
            if (Exit.isFailure(exit) && recoveryNotice !== undefined) {
              recoveryNotices.delete(recoveryNotice);
            }
          }),
        ),
      );
    },
    async retireUser() {
      const current = owner;
      if (!current) return;
      generation += 1;
      await current.synchronization.stop();
      await current.node.clearAuthentication();
      await Promise.allSettled(
        [...publishedApis].map(api => api.notifySignedOut()),
      );
      for (const detach of attachments.values()) detach();
    },
    close(): Promise<void> {
      if (closed !== undefined) return closed;
      const completion = Promise.withResolvers<void>();
      closed = completion.promise;
      closing = true;
      generation += 1;
      lifetime.abort();
      const current = owner;
      const stop = current?.synchronization.stop();
      let failure: unknown;
      let failed = false;
      for (const detach of attachments.values()) {
        try {
          detach();
        } catch (error) {
          if (!failed) {
            failed = true;
            failure = error;
          }
        }
      }
      void (async () => {
        await recovery?.catch(() => undefined);
        await serial;
        await Promise.allSettled([...preparing]);
        if (!failed && cleanupFailures.length > 0) {
          failed = true;
          failure = cleanupFailures[0];
        }
        try {
          await (current ?? owner)?.close();
        } catch (error) {
          if (!failed) {
            failed = true;
            failure = error;
          }
        }
        try {
          await stop;
        } catch (error) {
          if (!failed) {
            failed = true;
            failure = error;
          }
        }
        owner = undefined;
        if (failed) return Promise.reject(failure);
      })().then(completion.resolve, completion.reject);
      return closed;
    },
  };
}
