import { sessionKey } from '@zerospin/core/Node/sessionKey';
import type { IServiceSessionDefinition } from '@zerospin/core/serviceSession/types';
import { makeZerospinError, type IZerospinErrorJson } from '@zerospin/error';

import type { ICredentialsAdmission } from '../browserSession/types.ts';
import {
  assertSelectedRevision,
  readConnectedUser,
  subscribeConnectedUser,
} from '../connectedUser.ts';
import { attachToDevelopmentHistory } from '../Node/attachToDevelopmentHistory.ts';
import { awaitConnectionStep } from '../Node/awaitConnectionStep.ts';
import { BrowserRpc } from '../Node/BrowserRpc.ts';
import { closeNodeStorageOwner } from '../Node/closeNodeStorageOwner.ts';
import { makeNodeNamespaceLease } from '../Node/makeNodeNamespaceLease.ts';
import { makeWorkerConnections } from '../Node/makeWorkerConnections.ts';
import { NodeStorageOwnerBusyError } from '../Node/NodeErrors.ts';
import {
  assertNodeIdentity,
  assertServiceNodeRequest,
  type INodeExecution,
} from '../Node/nodeExecution.ts';
import { serviceJournals } from '../Node/nodeJournals.ts';
import {
  deniedSessionIdentity,
  isSessionDenial,
} from '../Node/nodeRetirement.ts';
import { makeServiceNodeNamespace } from '../Node/nodeStorageNamespaces.ts';
import { openWaSqliteNodeStorage } from '../Node/openWaSqliteNodeStorage.ts';
import { sharedWorkerVersion } from '../sharedWorkerVersion.ts';

import { makeServiceNodeDefinition } from './makeServiceNodeDefinition.ts';
import { makeServiceWorkerRuntime } from './makeServiceWorkerRuntime.ts';
import type { IServiceTabJournal } from './recoverServiceTabJournal.ts';
import { resolveServiceNode } from './resolveServiceNode.ts';
import { makeServiceSharedWorkerRoutingKey } from './serviceNodeRequest.ts';
import {
  serviceSessionDiscovery,
  serviceStorageLock,
} from './serviceSessionDiscovery.ts';
import {
  ServiceSharedWorkerApi,
  type IServiceSharedWorkerHost,
  type ServiceAttachmentSchema,
} from './ServiceSharedWorkerApi.ts';

type IServiceIdentityOwner = {
  key: string;
  storageGeneration: number;
  revision: number;
  namespace: ReturnType<typeof makeNodeNamespaceLease>;
  runtime: ReturnType<typeof makeServiceWorkerRuntime>;
  lifetime: AbortController;
  references: number;
  closing?: Promise<void>;
};

/** Authenticate ports independently, then acquire only their complete identity's durable Node. */
export function makeServiceSharedWorker(props: {
  execution: INodeExecution<IServiceSessionDefinition>;
  sqliteWasmUrl: string;
  name: string;
  routingKey: string;
}) {
  const { execution, sqliteWasmUrl, routingKey } = props;
  const identities = new Map<string, IServiceIdentityOwner>();

  const retire = (
    entry: IServiceIdentityOwner,
    revoke?: () => Promise<void>,
  ) => {
    if (entry.closing !== undefined) return entry.closing;
    const completion = Promise.withResolvers<void>();
    entry.closing = completion.promise;
    void entry.closing.catch(() => undefined);
    entry.namespace.preventOpening();
    if (revoke === undefined) entry.lifetime.abort();
    void closeNodeStorageOwner({
      ...(revoke === undefined
        ? {}
        : {
            connections: {
              close: async () => {
                try {
                  await revoke();
                } finally {
                  entry.lifetime.abort();
                }
              },
            },
          }),
      storage: entry.runtime,
      namespace: entry.namespace,
    }).then(() => {
      if (identities.get(entry.key) === entry) identities.delete(entry.key);
      completion.resolve();
    }, completion.reject);
    return completion.promise;
  };

  const release = (entry: IServiceIdentityOwner) => {
    entry.references -= 1;
    if (entry.references === 0) void retire(entry).catch(() => undefined);
  };

  const acquire = (
    key: string,
    revision: number,
    storageGeneration: number,
    storageScope: string,
    onAccessDenied: (
      producerGeneration: number,
      isCurrent?: () => boolean,
    ) => Promise<void>,
  ) => {
    const namespaceName = makeServiceNodeNamespace(key);
    const namespace = makeNodeNamespaceLease(namespaceName);
    let entry: IServiceIdentityOwner;
    let runtime: ReturnType<typeof makeServiceWorkerRuntime>;
    try {
      runtime = makeServiceWorkerRuntime({
        sessionKey: key,
        storageGeneration,
        storageScope,
        onAccessDenied,
        execution,
        ownership: namespace.ready,
        openStorage: ({
          create,
          recreate,
          developmentStorageId,
          signal,
          onCleanupFailure,
        }) =>
          openWaSqliteNodeStorage({
            namespace: namespaceName,
            developmentStorageId,
            sqliteWasmUrl,
            create,
            recreate,
            signal,
            onCleanupFailure,
          }),
      });
    } catch (error) {
      namespace.preventOpening();
      void namespace.close().catch(() => undefined);
      throw error;
    }
    entry = {
      key,
      storageGeneration,
      revision,
      namespace,
      runtime,
      references: 0,
      lifetime: new AbortController(),
    };
    identities.set(key, entry);
    return entry;
  };

  const connections = makeWorkerConnections(() => {
    const lifetime = new AbortController();
    const pending = new Set<Promise<unknown>>();
    const host: IServiceSharedWorkerHost = {
      async ready() {
        if (lifetime.signal.aborted) {
          throw makeZerospinError('node-tab-detached');
        }
        return {
          version: sharedWorkerVersion,
          artifactUrl: globalThis.location.href,
        };
      },
      attach(
        input,
        getAdmission,
        portSignal,
        recoveryNotice,
        journalBootstrap,
      ) {
        const work = attach(
          input,
          getAdmission,
          AbortSignal.any([lifetime.signal, portSignal]),
          recoveryNotice,
          journalBootstrap,
        );
        pending.add(work);
        void work.finally(() => pending.delete(work)).catch(() => undefined);
        return work;
      },
    };

    /*
     * A port reaches this Service host by routing key. Joining a Node
     * requires independent proof for this attachment.
     * 1. Verify the request and resolve the selected user's identity.
     * 2. Join the current owner or wait for the previous one to close.
     * 3. Wait for storage exclusion and recheck the selection.
     * 4. Transfer the owner's reference to the published attachment.
     */
    async function attach(
      input: typeof ServiceAttachmentSchema.Type,
      getAdmission: () => Promise<ICredentialsAdmission>,
      signal: AbortSignal,
      recoveryNotice?: (error: IZerospinErrorJson) => Promise<void>,
      journalBootstrap?: IServiceTabJournal,
    ) {
      // 1 — Check the Service lock before asking this tab for credentials.
      assertServiceNodeRequest(execution.sessionDefinition, input.request);
      if (
        (await awaitConnectionStep(
          makeServiceSharedWorkerRoutingKey(input.request),
          signal,
        )) !== routingKey
      ) {
        throw makeZerospinError('node-attachment-identity-mismatch');
      }
      const { revision } = input;
      const selection = await awaitConnectionStep(readConnectedUser(), signal);
      assertSelectedRevision(selection, revision);
      if (selection.userId !== input.userId) {
        throw makeZerospinError('node-authentication-identity-mismatch');
      }
      const scope = serviceStorageLock(routingKey);
      const subject = {
        revision,
        userId: input.userId,
        storageGeneration: input.storageGeneration,
      };
      const prepared = await serviceSessionDiscovery.prepare(subject, scope);
      const deny = (
        key: string,
        producerGeneration: number,
        isCurrent?: () => boolean,
      ) =>
        serviceSessionDiscovery.clean(subject, scope, undefined, {
          key,
          producerGeneration,
          isCurrent,
        });
      const resolved = await resolveServiceNode({
        ...input,
        getAdmission,
        revision,
        signal,
      }).catch(async error => {
        const identity = deniedSessionIdentity(error);
        if (!signal.aborted && !input.offline && identity) {
          assertNodeIdentity(execution.sessionDefinition, identity);
          const definition = await makeServiceNodeDefinition(input.request, {
            identity,
            identityBindings: input.request.lock.identityBindings,
          });
          await deny(
            await sessionKey(definition.identity),
            prepared.producerGeneration,
            () => !signal.aborted,
          );
        }
        throw error;
      });
      assertNodeIdentity(
        execution.sessionDefinition,
        resolved.definition.identity.claims.identity,
      );
      const key = await awaitConnectionStep(
        sessionKey(resolved.definition.identity),
        signal,
      );

      const storageGeneration = await serviceSessionDiscovery.reserve(
        input.request,
        subject,
        key,
        resolved.definition.identity.claims,
      );
      const opening: { producerGeneration: number | undefined } = prepared;
      const onAccessDenied = (
        producerGeneration: number,
        isCurrent?: () => boolean,
      ) => deny(key, producerGeneration, isCurrent);

      // 2 — A login change can retire an owner even if the same user returns.
      // Recheck discovery after every asynchronous close.
      let entry: IServiceIdentityOwner;
      while (true) {
        await awaitConnectionStep(
          serviceSessionDiscovery.check(
            key,
            revision,
            !resolved.online,
            storageGeneration,
          ),
          signal,
        );
        const prior = identities.get(key);
        if (prior && prior.revision !== revision) {
          await awaitConnectionStep(
            retire(prior, prior.runtime.retireUser),
            signal,
          );
        }
        if (prior?.closing !== undefined) {
          await awaitConnectionStep(prior.closing, signal);
          continue;
        }
        if (signal.aborted) throw makeZerospinError('node-tab-detached');
        if (prior && prior.storageGeneration !== storageGeneration) {
          throw makeZerospinError('node-authentication-cancelled');
        }
        entry =
          prior ??
          acquire(key, revision, storageGeneration, scope, onAccessDenied);
        entry.references += 1;
        break;
      }
      let retained = false;
      const current = entry;
      const attachmentSignal = AbortSignal.any([
        signal,
        current.lifetime.signal,
      ]);

      // 3 — A different worker build may still hold this identity's database.
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await awaitConnectionStep(
          Promise.race([
            current.namespace.ready,
            new Promise<never>((_, reject) => {
              timer = setTimeout(
                () =>
                  reject(
                    NodeStorageOwnerBusyError.make({
                      extra: { timeoutMs: 15000 },
                    }),
                  ),
                15000,
              );
            }),
          ]).finally(() => clearTimeout(timer)),
          attachmentSignal,
        );
        await awaitConnectionStep(
          serviceSessionDiscovery.check(
            key,
            revision,
            !resolved.online,
            storageGeneration,
          ),
          attachmentSignal,
        );

        // 4 — makeServiceWorkerRuntime owns preparation and synchronization.
        // A failed attachment must release the reference here instead.
        const attachResolved = (resolution: typeof resolved) =>
          BrowserRpc.run(
            current.runtime.attach(
              {
                ...resolution,
                opening,
                retryConnection: input.retryConnection,
                newSessionAttempt: input.newSessionAttempt,
              },
              getAdmission,
              recoveryNotice,
              attachmentSignal,
              journalBootstrap,
            ),
          );
        const attached = await attachToDevelopmentHistory({
          key,
          resolved,
          attach: attachResolved,
          reauthenticate: async () => {
            opening.producerGeneration =
              await serviceSessionDiscovery.producerGeneration(scope);
            return resolveServiceNode({
              ...input,
              boundClaims: resolved.definition.identity.claims,
              getAdmission,
              revision,
              signal,
            });
          },
        });
        if (attachmentSignal.aborted) {
          attached[Symbol.dispose]();
          throw makeZerospinError('node-tab-detached');
        }
        attached.ownAttachment(() => release(current));
        retained = true;
        return attached;
      } catch (error) {
        if (
          !signal.aborted &&
          resolved.online &&
          opening.producerGeneration !== undefined &&
          isSessionDenial(error)
        ) {
          await onAccessDenied(
            opening.producerGeneration,
            () => !signal.aborted,
          );
        }
        throw error;
      } finally {
        clearTimeout(timer);
        if (!retained) release(current);
      }
    }

    return {
      createApi: () => new ServiceSharedWorkerApi(host),
      close(connections: { close(): void }) {
        lifetime.abort();
        return closeNodeStorageOwner({
          connections,
          storage: {
            async close() {
              await Promise.allSettled([...pending]);
              // Durable cleanup failures remain bound to their identity and keep its lease.
              await Promise.allSettled(
                [...identities.values()].flatMap(entry =>
                  entry.closing === undefined ? [] : [entry.closing],
                ),
              );
            },
          },
        });
      },
    };
  });
  const unsubscribeRetirement = serviceJournals.subscribe(
    ({ keys, generation }) => {
      for (const key of keys) {
        const entry = identities.get(key);
        if (entry && entry.storageGeneration <= generation) {
          void retire(entry).catch(() => undefined);
        }
      }
    },
  );
  const unsubscribe = subscribeConnectedUser(() => {
    void readConnectedUser()
      .then(selection =>
        Promise.all(
          [...identities.values()]
            .filter(entry => entry.revision < selection.revision)
            .map(entry => retire(entry, entry.runtime.retireUser)),
        ),
      )
      .catch(() => undefined);
  });
  return () => {
    unsubscribeRetirement();
    unsubscribe();
    return connections.close();
  };
}
