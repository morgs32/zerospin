import type { IAggregateSessionDefinition } from '@zerospin/core/aggregateSession/types';
import { sessionKey } from '@zerospin/core/Node/sessionKey';
import { makeZerospinError } from '@zerospin/error';
import { isEqual } from 'es-toolkit';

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
  assertAggregateNodeRequest,
  assertNodeIdentity,
  type INodeExecution,
} from '../Node/nodeExecution.ts';
import { aggregateJournals } from '../Node/nodeJournals.ts';
import {
  deniedSessionIdentity,
  isSessionDenial,
} from '../Node/nodeRetirement.ts';
import { makeAggregateNodeNamespace } from '../Node/nodeStorageNamespaces.ts';
import { openWaSqliteNodeStorage } from '../Node/openWaSqliteNodeStorage.ts';
import { sharedWorkerVersion } from '../sharedWorkerVersion.ts';

import { makeAggregateSharedWorkerRoutingKey } from './aggregateNodeRequest.ts';
import {
  aggregateSessionDiscovery,
  type IAggregateAccessCleanup,
} from './aggregateSessionDiscovery.ts';
import {
  AggregateSharedWorkerApi,
  type IAggregateSharedWorkerHost,
} from './AggregateSharedWorkerApi.ts';
import { makeAggregateNodeDefinition } from './makeAggregateNodeDefinition.ts';
import { makeAggregateWorkerRuntime } from './makeAggregateWorkerRuntime.ts';
import { resolveAggregateNode } from './resolveAggregateNode.ts';

type IAggregateIdentityOwner = {
  key: string;
  projection: unknown;
  revision: number;
  storageGeneration: number;
  runtime: ReturnType<typeof makeAggregateWorkerRuntime>;
  namespace: ReturnType<typeof makeNodeNamespaceLease>;
  lifetime: AbortController;
  references: number;
  closing?: Promise<void>;
  failed: boolean;
  failure?: unknown;
};

/** Route ports independently; acquire storage only after each attachment proves its identity. */
export function makeAggregateSharedWorker(props: {
  execution: INodeExecution<IAggregateSessionDefinition>;
  sqliteWasmUrl: string;
  name: string;
  routingKey: string;
  onAggregateAccessDenied?: IAggregateAccessCleanup | undefined;
}) {
  const { execution, sqliteWasmUrl, routingKey, onAggregateAccessDenied } =
    props;
  const identities = new Map<string, IAggregateIdentityOwner>();

  const retire = (
    entry: IAggregateIdentityOwner,
    revoke?: () => Promise<void>,
  ): Promise<void> => {
    if (entry.closing !== undefined) return entry.closing;
    const completion = Promise.withResolvers<void>();
    entry.closing = completion.promise;
    void completion.promise.catch(() => undefined);
    // Reserve the closing gate before revocation can reenter reference release.
    entry.namespace.preventOpening();
    if (revoke === undefined) entry.lifetime.abort();
    void Promise.resolve()
      .then(() =>
        closeNodeStorageOwner({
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
        }),
      )
      .then(
        () => {
          if (identities.get(entry.key) === entry) identities.delete(entry.key);
          completion.resolve();
        },
        error => {
          entry.failed = true;
          entry.failure = error;
          completion.reject(error);
        },
      );
    return completion.promise;
  };

  const release = (entry: IAggregateIdentityOwner) => {
    entry.references -= 1;
    if (entry.references === 0 && entry.closing === undefined) {
      void retire(entry).catch(() => undefined);
    }
  };

  const acquire = (
    key: string,
    revision: number,
    storageGeneration: number,
    storageScope: string,
    projection: unknown,
    onAccessDenied: (
      checkedProducerGeneration: number,
      isCurrent?: () => boolean,
    ) => Promise<void>,
  ) => {
    const namespace = makeNodeNamespaceLease(makeAggregateNodeNamespace(key));
    try {
      const runtime = makeAggregateWorkerRuntime({
        sessionKey: key,
        storageScope,
        storageGeneration,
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
            namespace: makeAggregateNodeNamespace(key),
            developmentStorageId,
            sqliteWasmUrl,
            create,
            recreate,
            signal,
            onCleanupFailure,
          }),
      });
      const entry: IAggregateIdentityOwner = {
        key,
        projection,
        revision,
        storageGeneration,
        namespace,
        runtime,
        lifetime: new AbortController(),
        references: 0,
        failed: false,
      };
      identities.set(key, entry);
      return entry;
    } catch (error) {
      namespace.preventOpening();
      void namespace.close().catch(() => undefined);
      throw error;
    }
  };

  const connections = makeWorkerConnections(() => {
    const group = new AbortController();
    const working = new Set<Promise<unknown>>();

    /*
     * A port reaches this Aggregate host by routing key. Joining a Node
     * requires independent proof for this attachment.
     * 1. Verify the request and resolve the selected user's identity.
     * 2. Join the current owner or wait for the previous one to close.
     * 3. Wait for storage exclusion and recheck the selection.
     * 4. Transfer the owner's reference to the published attachment.
     */
    const attach: IAggregateSharedWorkerHost['attach'] = async (
      input,
      getAdmission,
      portSignal,
      telemetry,
      recoveryNotice,
      journalBootstrap,
    ) => {
      const signal = AbortSignal.any([group.signal, portSignal]);

      // 1 — Check the lock and Aggregate ID before asking this tab for credentials.
      assertAggregateNodeRequest(execution.sessionDefinition, input.request);
      if (
        (await awaitConnectionStep(
          makeAggregateSharedWorkerRoutingKey(input.request, input.aggregateId),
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
      const opening = await awaitConnectionStep(
        aggregateSessionDiscovery.prepare(
          input,
          routingKey,
          onAggregateAccessDenied,
        ),
        signal,
      );
      const deny = (
        key: string,
        producerGeneration: number,
        isCurrent?: () => boolean,
      ) =>
        aggregateSessionDiscovery.deny(
          input,
          routingKey,
          key,
          producerGeneration,
          onAggregateAccessDenied,
          isCurrent,
        );
      const refuse = async (error: unknown, key?: string): Promise<never> => {
        if (
          !signal.aborted &&
          !input.offline &&
          opening.producerGeneration !== undefined &&
          isSessionDenial(error)
        ) {
          if (!key) {
            const identity = deniedSessionIdentity(error);
            if (!identity) throw error;
            assertNodeIdentity(execution.sessionDefinition, identity);
            const definition = await makeAggregateNodeDefinition(
              input.request,
              {
                identity,
                aggregateId: input.aggregateId,
                projection: {},
                identityBindings: input.request.lock.identityBindings,
              },
              input.aggregateId,
            );
            key = await sessionKey(definition.identity);
          }
          await deny(key, opening.producerGeneration, () => !signal.aborted);
        }
        throw error;
      };
      const resolved = await resolveAggregateNode({
        ...input,
        getAdmission,
        revision,
        signal,
      }).catch(refuse);
      assertNodeIdentity(
        execution.sessionDefinition,
        resolved.definition.identity.claims.identity,
      );
      const key = await awaitConnectionStep(
        sessionKey(resolved.definition.identity),
        signal,
      );

      const storageGeneration = await awaitConnectionStep(
        aggregateSessionDiscovery.reserve(
          input,
          routingKey,
          key,
          resolved.definition.identity.claims,
        ),
        signal,
      );

      const checkAttachment = () =>
        aggregateSessionDiscovery.check(
          key,
          revision,
          !resolved.online,
          storageGeneration,
        );
      // 2 — A login change can retire an owner even if the same user returns.
      // Recheck discovery after every asynchronous close.
      const { projection } = resolved.definition.identity.claims;
      let entry: IAggregateIdentityOwner;
      for (;;) {
        await awaitConnectionStep(checkAttachment(), signal);
        const prior = identities.get(key);
        if (prior?.failed) throw prior.failure;
        if (
          prior &&
          !resolved.online &&
          !isEqual(prior.projection, projection)
        ) {
          throw makeZerospinError('session-claims-mismatch');
        }
        if (
          prior &&
          (prior.revision !== revision ||
            !isEqual(prior.projection, projection))
        ) {
          await awaitConnectionStep(
            retire(prior, prior.runtime.retireUser),
            signal,
          );
        }
        if (prior?.closing !== undefined) {
          await awaitConnectionStep(prior.closing, signal);
          continue;
        }
        if (prior && prior.storageGeneration !== storageGeneration) {
          throw makeZerospinError('node-authentication-cancelled');
        }
        entry =
          prior ??
          acquire(
            key,
            revision,
            storageGeneration,
            opening.scope,
            projection,
            (producerGeneration, isCurrent) =>
              deny(key, producerGeneration, isCurrent),
          );
        entry.references += 1;
        break;
      }
      const joinedSignal = AbortSignal.any([signal, entry.lifetime.signal]);
      let retained = false;
      let stopTelemetry: (() => void) | undefined;

      // 3 — A different worker build may still hold this identity's database.
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await awaitConnectionStep(
          Promise.race([
            entry.namespace.ready,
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
          joinedSignal,
        );
        await awaitConnectionStep(checkAttachment(), joinedSignal);
        if (telemetry !== undefined) {
          stopTelemetry = entry.runtime.observeTelemetry(
            telemetry.send,
            telemetry.release,
          );
        }

        // 4 — makeAggregateWorkerRuntime owns preparation and synchronization.
        // A failed attachment must release the reference here instead.
        const attachResolved = (resolution: typeof resolved) =>
          BrowserRpc.run(
            entry.runtime.attach(
              {
                ...resolution,
                opening,
                retryConnection: input.retryConnection,
                newSessionAttempt: input.newSessionAttempt,
                diagnostics: input.diagnostics,
              },
              getAdmission,
              recoveryNotice,
              joinedSignal,
              journalBootstrap,
            ),
          );
        const attached = await attachToDevelopmentHistory({
          key,
          resolved,
          attach: attachResolved,
          reauthenticate: async () => {
            opening.producerGeneration =
              await aggregateSessionDiscovery.producerGeneration(opening.scope);
            return resolveAggregateNode({
              ...input,
              boundClaims: resolved.definition.identity.claims,
              getAdmission,
              revision,
              signal,
            });
          },
        });
        try {
          await awaitConnectionStep(checkAttachment(), joinedSignal);
          attached.ownAttachment(() => {
            try {
              stopTelemetry?.();
            } finally {
              release(entry);
            }
          });
          retained = true;
          return attached;
        } finally {
          if (!retained) attached[Symbol.dispose]();
        }
      } catch (error) {
        return await refuse(error, key);
      } finally {
        clearTimeout(timer);
        if (!retained) {
          try {
            stopTelemetry?.();
          } finally {
            release(entry);
          }
        }
      }
    };
    const host: IAggregateSharedWorkerHost = {
      async ready() {
        if (group.signal.aborted) throw makeZerospinError('node-tab-detached');
        return {
          version: sharedWorkerVersion,
          artifactUrl: globalThis.location.href,
        };
      },
      attach(...args) {
        const work = attach(...args);
        working.add(work);
        void work.finally(() => working.delete(work)).catch(() => undefined);
        return work;
      },
    };
    return {
      createApi: () => new AggregateSharedWorkerApi(host),
      close(ports: { close(): void }) {
        group.abort();
        return closeNodeStorageOwner({
          connections: ports,
          storage: {
            async close() {
              await Promise.allSettled([...working]);
              await Promise.allSettled(
                [...identities.values()].map(entry => entry.closing),
              );
            },
          },
        });
      },
    };
  });
  const unsubscribeRetirement = aggregateJournals.subscribe(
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
