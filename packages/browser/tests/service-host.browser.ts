import { selectConnectedUser } from '@zerospin/browser/connectedUser';
import { acquireWorkerPort } from '@zerospin/browser/Node/acquireWorkerPort';
import { assertWorkerArtifact } from '@zerospin/browser/Node/assertWorkerArtifact';
import { closeNodeStorageOwner } from '@zerospin/browser/Node/closeNodeStorageOwner';
import { makeNodeNamespaceLease } from '@zerospin/browser/Node/makeNodeNamespaceLease';
import { openServiceNodeExecution } from '@zerospin/browser/Node/nodeExecution';
import { makeServiceNodeNamespace } from '@zerospin/browser/Node/nodeStorageNamespaces';
import { openWaSqliteNodeStorage } from '@zerospin/browser/Node/openWaSqliteNodeStorage';
import { publicRpcError } from '@zerospin/browser/Node/publicRpcError';
import { makeServiceNodeDefinition } from '@zerospin/browser/ServiceNode/makeServiceNodeDefinition';
import {
  makeServiceSharedWorkerRoutingKey,
  type IServiceNodeRequest,
} from '@zerospin/browser/ServiceNode/serviceNodeRequest';
import { serviceSessionDiscovery } from '@zerospin/browser/ServiceNode/serviceSessionDiscovery';
import type { ServiceSharedWorkerApi } from '@zerospin/browser/ServiceNode/ServiceSharedWorkerApi';
import { makeServiceSharedWorkerName } from '@zerospin/browser/sharedWorkerNames';
import { sharedWorkerVersion } from '@zerospin/browser/sharedWorkerVersion';
import { makeStagedCommandJournal } from '@zerospin/browser/stagedCommandJournal/makeStagedCommandJournal';
import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import type { IAdmissionRequest } from '@zerospin/core/identity/types';
import { defineModel } from '@zerospin/core/models/defineModel';
import { makeModel } from '@zerospin/core/models/make/makeModel';
import { sessionKey } from '@zerospin/core/Node/sessionKey';
import { ServiceNode } from '@zerospin/core/ServiceNode/ServiceNode';
import { ServiceNodeCommandSchema } from '@zerospin/core/ServiceNode/ServiceNodeCommandSchema';
import type { IServiceNodeCommand } from '@zerospin/core/ServiceNode/types';
import { makeServiceSessionDefinition } from '@zerospin/core/serviceSession/make/makeServiceSessionDefinition';
import { makeServiceSessionLock } from '@zerospin/core/serviceSession/make/makeServiceSessionLock';
import { primitives } from '@zerospin/shapes';
import { newMessagePortRpcSession, RpcStub, RpcTarget } from 'capnweb';
import { sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import {
  counterDeliveryFields,
  hostCommandAssignments,
  installHostRecoveryTransport,
  makeHostHistory,
  migrationOffline,
  previousDevHistory,
  stampNewerSchema,
  type IHostBackendObservation,
  type IHostRegistration,
} from './aggregate-host.browser.ts';

const counter = makeModel({
  definition: defineModel({ name: 'counter', abbreviation: 'cnt' }),
  version: 1,
  attributes: { amount: primitives.integer() },
  indexes: [],
});
const models = { counter };
const identity = makeIdentity({
  memberId: primitives.text(),
  organizationId: primitives.text(),
});
const increment = makeContract({
  definition: defineServiceContract('increment'),
  version: 1,
  payload: { authorId: identity.memberId },
  result: Schema.Number,
  models: {
    counter: {
      model: models.counter,
      fields: ['createdAt', 'updatedAt', 'amount'],
    },
  },
  operations: { update: counter.operations.update },
  program: Effect.fn('serviceHost.increment')(function* ({ db, operations }) {
    const row = yield* db.findFirst(counter, {
      where: { id: { eq: 'cnt_shared' } },
    });
    if (row === undefined) throw new Error('Missing seeded host counter');
    yield* operations.update({
      resourceId: row.id,
      attributes: { amount: row.amount + 1 },
    });
    return row.amount + 1;
  }),
});

const createCounter = makeContract({
  definition: defineServiceContract('createCounter'),
  version: 1,
  payload: {},
  result: Schema.Number,
  operations: { create: counter.operations.create },
  program: Effect.fn('serviceHost.createCounter')(function* (props) {
    const { operations } = props;
    yield* operations.create({
      resourceId: 'cnt_shared',
      attributes: { amount: 1 },
    });
    return 1;
  }),
});
export const serviceHostDefinition = makeServiceSessionDefinition({
  identity,
  systemName: 'plan234Host',
  serviceName: 'counter',
  serviceVersion: 1,
  actorName: 'member',
  actorVersion: 1,
  sessionName: 'counter',
  models,
  contracts: { createCounter, increment },
});
export const serviceHostWasmUrl = new URL(
  '../dist/sqlite.wasm',
  import.meta.url,
).href;

export interface IServiceHostPrepared {
  request: IServiceNodeRequest;
  claims: {
    identity: { organizationId: string; memberId: string };
    identityBindings: typeof serviceHostDefinition.identityBindings;
  };
  revision: number;
  sessionKey: string;
  name: string;
  namespace: string;
  nodeId: string;
}

/** Seed a new test namespace; all subsequent model changes come from command replay. */
export async function prepareServiceHost(
  uniqueRunId: string,
  apiUrl = 'https://plan234-host.invalid',
  seedCounter = true,
): Promise<IServiceHostPrepared> {
  const claims = {
    identity: { organizationId: 'org', memberId: uniqueRunId },
    identityBindings: serviceHostDefinition.identityBindings,
  };
  const request: IServiceNodeRequest = {
    localAccountId: uniqueRunId,
    apiUrl,
    publishableKey: 'pub_plan234_host',
    systemName: serviceHostDefinition.systemName,
    serviceName: serviceHostDefinition.serviceName,
    serviceVersion: serviceHostDefinition.serviceVersion,
    sessionName: serviceHostDefinition.sessionName,
    lock: makeServiceSessionLock(serviceHostDefinition),
  };
  const definition = await makeServiceNodeDefinition(request, claims);
  const key = await sessionKey(definition.identity);
  const name = makeServiceSharedWorkerName(
    await makeServiceSharedWorkerRoutingKey(request),
  );
  const storageNamespace = makeServiceNodeNamespace(key);
  const namespace = makeNodeNamespaceLease(storageNamespace);
  await namespace.ready;
  let storage: Awaited<ReturnType<typeof openWaSqliteNodeStorage>> | undefined;
  let execution:
    | Awaited<ReturnType<typeof openServiceNodeExecution>>
    | undefined;
  let node: ServiceNode | undefined;
  let nodeId: string;
  try {
    if (
      (await indexedDB.databases()).some(db => db.name === storageNamespace)
    ) {
      throw new Error('Host fixture requires a fresh test namespace');
    }
    storage = await openWaSqliteNodeStorage({
      namespace: storageNamespace,
      sqliteWasmUrl: serviceHostWasmUrl,
      create: true,
    });
    execution = await openServiceNodeExecution(
      { sessionDefinition: serviceHostDefinition },
      definition,
    );
    node = new ServiceNode(
      storage.db,
      definition,
      execution.view,
      serviceHostDefinition,
    );
    await node.initializeConnectedStorage(true);
    await node.initializeBaseline({
      serviceIndex: 0,
      dispositionChainHash: '0'.repeat(64),
      resolvedThrough: 0,
      resources: seedCounter
        ? [
            {
              modelName: 'counter',
              version: 1,
              id: 'cnt_shared',
              createdAt: new Date('2026-10-27T00:00:00.000Z'),
              updatedAt: new Date('2026-10-27T00:00:00.000Z'),
              amount: 0,
            },
          ]
        : [],
    });
    nodeId = (await node.snapshot()).metadata.nodeId;
  } finally {
    await closeNodeStorageOwner({
      ...(node === undefined ? {} : { node }),
      ...(execution === undefined
        ? {}
        : { runtime: { dispose: execution.close } }),
      ...(storage === undefined ? {} : { storage }),
      namespace,
    });
  }
  const { revision } = await selectConnectedUser(request.localAccountId);
  await serviceSessionDiscovery.remember(request, claims, revision);
  return {
    request,
    claims,
    revision,
    sessionKey: key,
    name,
    namespace: storageNamespace,
    nodeId,
  };
}

/** Give only a newly seeded fixture an unsupported, nonzero schema stamp. */
export async function prepareServiceSchemaRefusal(uniqueRunId: string) {
  const prepared = await prepareServiceHost(uniqueRunId);
  await stampNewerSchema(prepared.namespace);
  return prepared;
}

const incrementInput = {
  id: null,
  nodeId: null,
  nodeIndex: null,
  pushIndex: null,
  sessionId: 'sesn_browser_host',
  serviceName: serviceHostDefinition.serviceName,
  commandName: 'increment',
  contractVersion: 1,
  actorName: serviceHostDefinition.actorName,
  actorVersion: serviceHostDefinition.actorVersion,
  sessionName: serviceHostDefinition.sessionName,
} as const;

/** Exercise the real worker port; unavailable networking may reopen its eligible retained identity. */
export async function connectServiceHost(
  prepared: IServiceHostPrepared,
  workerUrl: string,
  attachmentInput: unknown = {
    request: prepared.request,
    userId: prepared.request.localAccountId,
    revision: prepared.revision,
    storageGeneration: 0,
    offline: true,
  },
) {
  const controller = new AbortController();
  const acquired = await acquireWorkerPort({
    sharedWorkerUrl: workerUrl,
    name: makeServiceSharedWorkerName(
      await makeServiceSharedWorkerRoutingKey(prepared.request),
    ),
    signal: controller.signal,
    onError: () => controller.abort(),
  });
  let providerCalls = 0;
  const admission = new RpcStub(() => {
    providerCalls += 1;
    return Promise.resolve({
      credentials: { token: JSON.stringify(prepared.claims) },
    });
  });
  const api = newMessagePortRpcSession<ServiceSharedWorkerApi>(
    acquired.port,
    undefined,
    { onSendError: publicRpcError },
  );
  let closed = false;
  const release = () => {
    if (closed) return;
    closed = true;
    admission[Symbol.dispose]();
    api[Symbol.dispose]();
    acquired.close();
    controller.abort();
  };
  try {
    const workerReady = await api.ready();
    assertWorkerArtifact(acquired.artifactUrl, workerReady);
    if (workerReady.version !== sharedWorkerVersion) {
      throw new Error('Host worker version mismatch');
    }
    const attachment = await api.attach(attachmentInput, admission);
    return {
      api,
      attachment,
      workerReady,
      snapshot: () => attachment.snapshot(),
      async receive(command: IServiceNodeCommand) {
        const subscriber = await attachment.getStagedCommandSubscriber(
          prepared.nodeId,
        );
        try {
          return await subscriber.receive([command]);
        } finally {
          subscriber[Symbol.dispose]();
        }
      },
      get providerCalls() {
        return providerCalls;
      },
      async close() {
        try {
          await attachment.dispose();
        } finally {
          attachment[Symbol.dispose]();
          release();
        }
      },
    };
  } catch (error) {
    release();
    throw error;
  }
}

export async function inspectServiceHost(prepared: IServiceHostPrepared) {
  const namespace = makeNodeNamespaceLease(prepared.namespace);
  await namespace.ready;
  let storage: Awaited<ReturnType<typeof openWaSqliteNodeStorage>> | undefined;
  try {
    storage = await openWaSqliteNodeStorage({
      namespace: prepared.namespace,
      sqliteWasmUrl: serviceHostWasmUrl,
      create: false,
    });
    return {
      metadata: await storage.db.values(sql`SELECT * FROM nodeMetadata`),
      commands: await storage.db.values(
        sql`SELECT * FROM commands ORDER BY nodeIndex`,
      ),
      resources: await storage.db.values(sql`SELECT * FROM counter`),
      version: await storage.db.values(sql`PRAGMA user_version`),
      ledger: await storage.db.values(
        sql`SELECT * FROM applied_migrations ORDER BY migrationId`,
      ),
      schema: await storage.db.values(
        sql`SELECT type, name, sql FROM sqlite_schema ORDER BY type, name`,
      ),
    };
  } finally {
    await closeNodeStorageOwner({
      ...(storage === undefined ? {} : { storage }),
      namespace,
    });
  }
}

export function installServiceRecoveryBackend(
  finalize: boolean | 'conflict' = false,
  submissions = false,
) {
  const history = makeHostHistory();
  const repaired = new Set<string>();
  const renewedDeadline = 4102444860000;
  class Session extends RpcTarget {
    constructor(
      readonly claims: typeof serviceHostDefinition.claimsSchema.Type,
      readonly environment: 'dev' | 'production',
      readonly observation: IHostBackendObservation,
      readonly localReset: boolean,
      readonly renewed: boolean,
    ) {
      super();
    }

    registerNode(input: { args: readonly [IHostRegistration] }) {
      if (!this.renewed) {
        throw new Error('Service registration repeated provisioning');
      }
      return history.register(this, input.args[0]);
    }

    async getSnapshot(input: { args: readonly [{ nodeId: string | null }] }) {
      if (!this.renewed) {
        throw new Error('Service snapshot repeated provisioning');
      }
      if (this.claims.identity.memberId.startsWith('deny-successor-')) {
        return {
          link: null,
          result: {
            _tag: 'Failure',
            failure: {
              _tag: 'ZerospinError',
              code: 'session-access-revoked',
              message: 'session-access-revoked',
              status: null,
              cause: null,
              extra: null,
            },
          },
        };
      }
      repaired.add(this.claims.identity.memberId);
      this.observation.record({
        type: 'snapshot',
        nodeId: input.args[0].nodeId,
      });
      return {
        link: null,
        result: {
          _tag: 'Success',
          success: {
            environment: this.environment,
            ...history.metadata(this),
            serviceName: serviceHostDefinition.serviceName,
            serviceVersion: serviceHostDefinition.serviceVersion,
            actorName: serviceHostDefinition.actorName,
            actorVersion: serviceHostDefinition.actorVersion,
            sessionName: serviceHostDefinition.sessionName,
            claims: this.claims,
            serviceIndex: 0,
            dispositionChainHash: '0'.repeat(64),
            resolvedThrough: 0,
            resources: [
              {
                modelName: 'counter',
                version: 1,
                id: 'cnt_shared',
                amount: 0,
                createdAt: new Date('2026-10-27T00:00:00.000Z'),
                updatedAt: new Date('2026-10-27T00:00:00.000Z'),
              },
            ],
          },
        },
      };
    }

    async getCommandHistory(input: {
      args: readonly [{ limit: number; beforeActorCommandIndex?: number }];
    }) {
      if (this.claims.identity.organizationId === 'history') {
        const { limit, beforeActorCommandIndex = 3 } = input.args[0];
        this.observation.record({
          type: 'history-page',
          payload: String(beforeActorCommandIndex),
        });
        // The other tab can commit a live row before this captured page returns.
        await navigator.locks.request('service-history-page', () => undefined);
        const rows = [2, 1].filter(index => index < beforeActorCommandIndex);
        const commands = rows.slice(0, limit).map(actorCommandIndex => ({
          id: 'cmd_page' + actorCommandIndex,
          commandName: 'increment',
          contractVersion: 1,
          actorName: 'member',
          actorVersion: 1,
          serviceVersion: 1,
          serviceIndex: actorCommandIndex,
          actorCommandIndex,
          payload: {},
          sessionId: null,
          sessionIndex: null,
          outcome: {
            phase: 'execution',
            _tag: 'Success',
            success: 1,
            finalizedAt: new Date(100),
          },
        }));
        return {
          link: null,
          result: {
            _tag: 'Success',
            success: { commands, hasOlder: rows.length > limit },
          },
        };
      }
      return {
        link: null,
        result: { _tag: 'Success', success: { commands: [], hasOlder: false } },
      };
    }

    async createWebSocketTicket() {
      const refusal =
        this.renewed &&
        repaired.has(this.claims.identity.memberId) &&
        this.claims.identity.memberId.startsWith('deny-after-repair-')
          ? 'session-access-revoked'
          : await this.observation.accessFailure?.();
      this.observation.record({ type: 'ticket' });
      if (!this.renewed) this.observation.record({ type: 'session-opened' });
      await this.observation.waitForTicket();
      if (refusal) {
        this.observation.record({ type: refusal });
        return {
          link: null,
          result: {
            _tag: 'Failure',
            failure: {
              _tag: 'ZerospinError',
              code: refusal,
              message: refusal,
              status: null,
              cause: null,
              extra:
                refusal === 'session-access-revoked'
                  ? { identity: this.claims.identity }
                  : null,
            },
          },
        };
      }
      if (this.localReset && this.observation.systemStarting()) {
        return {
          link: null,
          result: {
            _tag: 'Failure' as const,
            failure: {
              _tag: 'ZerospinError',
              code: 'node-development-system-starting',
              message: 'The local development System is starting.',
              status: 503,
              cause: null,
              extra: null,
            },
          },
        };
      }
      return {
        link: null,
        result: {
          _tag: 'Success',
          success: {
            ticket:
              this.claims.expiresAt === renewedDeadline ? 'editor' : 'fixture',
            openProof: {
              signature: 'service-open',
              expiresAt: this.claims.expiresAt ?? null,
            },
            // Simulate a ticket with the right keys but a value outside the Session definition.
            claims:
              this.claims.identity.organizationId === 'malformed-ticket'
                ? {
                    ...this.claims,
                    identity: { ...this.claims.identity, organizationId: 42 },
                  }
                : this.claims,
            environment: this.environment,
            ...history.metadata(this),
          },
        },
      };
    }
  }
  class Admission extends RpcTarget {
    constructor(
      readonly claims: typeof serviceHostDefinition.claimsSchema.Type,
      readonly environment: 'dev' | 'production',
      readonly observation: IHostBackendObservation,
      readonly localReset: boolean,
    ) {
      super();
    }

    authorize(input: {
      openProof?: { signature: string; expiresAt: number | null };
      expectedClaims?: unknown;
    }) {
      const renewal =
        input.openProof?.signature === 'service-open' &&
        input.expectedClaims !== undefined;
      if (renewal && input.openProof?.expiresAt === renewedDeadline) {
        this.observation.record({ type: 'renewed-proof' });
      }
      return new Session(
        this.claims,
        this.environment,
        this.observation,
        this.localReset,
        renewal,
      );
    }
  }
  class Service extends RpcTarget {
    constructor(
      readonly environment: 'dev' | 'production',
      readonly observation: IHostBackendObservation,
      readonly localReset: boolean,
    ) {
      super();
    }

    admit(request: IAdmissionRequest) {
      const claims = Schema.decodeUnknownSync(
        Schema.fromJsonString(serviceHostDefinition.claimsSchema),
      )(
        Schema.decodeUnknownSync(Schema.Struct({ token: Schema.String }))(
          request.credentials,
        ).token,
      );
      return new Admission(
        claims,
        this.environment,
        this.observation,
        this.localReset,
      );
    }
  }
  class Gateway extends RpcTarget {
    constructor(
      readonly environment: 'dev' | 'production',
      readonly observation: IHostBackendObservation,
      readonly localReset: boolean,
    ) {
      super();
    }

    service() {
      return new Service(this.environment, this.observation, this.localReset);
    }
  }
  const assignmentFor = hostCommandAssignments(
    serviceHostDefinition.serviceName,
  );
  return installHostRecoveryTransport({
    gateway: (url, observation) =>
      new Gateway(
        url.hostname.includes('-dev-') ||
          url.pathname.startsWith('/__zerospin-test__/plan283-dev-reset-')
          ? 'dev'
          : 'production',
        observation,
        url.hostname === 'zerospin.qrk.localhost' &&
          url.pathname.startsWith('/__zerospin-test__/plan283-dev-reset-'),
      ),
    reply: message => {
      if (message.type === 'resume') {
        return {
          type: 'replay-complete',
          serviceIndex: finalize ? (message.serviceIndex ?? 0) : 0,
          dispositionChainHash: finalize
            ? message.dispositionChainHash
            : '0'.repeat(64),
          outcomeIndex: finalize ? (message.outcomeIndex ?? 0) : 0,
        };
      }
      const command = message.command;
      if (command === undefined) {
        throw new Error('Fixture push omitted its command');
      }
      const assignment = assignmentFor(command.nodeId, command.pushIndex);
      if (!assignment) {
        return {
          type: 'serviceCommandAdmission',
          pushIndex: command.pushIndex,
          admission: { _tag: 'AlreadyAdmitted' },
        };
      }
      const { id, index } = assignment;
      const admission = {
        type: 'serviceCommandAdmission',
        admission: { _tag: 'Admitted', id },
        pushIndex: command.pushIndex,
      };
      if (!finalize) return [admission];
      const fields = counterDeliveryFields(
        submissions && index === 2 ? 'conflict' : finalize,
        'cnt_shared',
        index,
      );
      const finalizedAt = '2026-10-27T01:00:00.000Z';
      return [
        admission,
        {
          type: 'commands',
          commands: [
            {
              id,
              pushIndex: command.pushIndex,
              serviceIndex: index,
              dispositionChainHash: index.toString(16).padStart(64, '0'),
              ...fields,
              commandName: submissions ? 'increment' : fields.commandName,
              outcome: fields.failure
                ? { _tag: 'Failure', failure: fields.failure, finalizedAt }
                : { _tag: 'Success', success: index, finalizedAt },
            },
          ],
        },
      ];
    },
  });
}

export async function prepareServiceRecovery(
  uniqueRunId: string,
  mode:
    | 'preserve'
    | 'fallback'
    | 'unreadable'
    | 'bounded'
    | 'retry'
    | 'live'
    | 'live-reset'
    | 'reset',
  environment: 'dev' | 'production' = 'production',
) {
  if ((mode === 'reset' || mode === 'live-reset') && environment !== 'dev') {
    throw new Error(
      'The reset fixture requires the local development environment',
    );
  }
  const prepared = await prepareServiceHost(
    uniqueRunId,
    mode === 'reset' || mode === 'live-reset'
      ? `https://zerospin.qrk.localhost/__zerospin-test__/plan283-dev-reset-${mode === 'live-reset' ? 'live-' : ''}${uniqueRunId}`
      : `https://plan283-${environment}-${mode}-${uniqueRunId}.invalid`,
  );
  const namespace = makeNodeNamespaceLease(prepared.namespace);
  await namespace.ready;
  const definition = await makeServiceNodeDefinition(
    prepared.request,
    prepared.claims,
  );
  const execution = await openServiceNodeExecution(
    { sessionDefinition: serviceHostDefinition },
    definition,
  );
  let storage: Awaited<ReturnType<typeof openWaSqliteNodeStorage>> | undefined;
  let node: ServiceNode | undefined;
  try {
    storage = await openWaSqliteNodeStorage({
      namespace: prepared.namespace,
      sqliteWasmUrl: serviceHostWasmUrl,
      create: false,
    });
    node = new ServiceNode(
      storage.db,
      definition,
      execution.view,
      serviceHostDefinition,
    );
    await node.initializeConnectedStorage(false);
    await node.setPushPaused(false);
    const original: IServiceNodeCommand = {
      ...incrementInput,
      claims: prepared.claims,
      payload: JSON.stringify({ authorId: prepared.claims.identity.memberId }),
      sessionIndex: 1,
      stagingOutcome: { result: 1, completedAt: '2026-10-27T00:00:00.000Z' },
    };
    await node.accept(original);
    if (mode === 'reset' || mode === 'unreadable' || mode === 'fallback') {
      makeStagedCommandJournal({
        prefix: 'service',
        identityKey: prepared.sessionKey,
        nodeId: prepared.nodeId,
        decode: Schema.decodeUnknownSync(ServiceNodeCommandSchema),
      }).write({
        ...original,
        sessionIndex: 2,
        stagingOutcome: { ...original.stagingOutcome, result: 2 },
      });
    }
    if (mode === 'fallback') {
      await storage.db.run(sql`PRAGMA user_version = 2147483646`);
    }
    if (mode === 'reset' || mode === 'live-reset') {
      await serviceSessionDiscovery.remember(
        prepared.request,
        prepared.claims,
        prepared.revision,
        previousDevHistory,
      );
    }
    if (mode === 'reset' || mode === 'unreadable') {
      // The disposable catalog is unreadable even to ordinary SQLite queries.
      await storage.db.run(sql`PRAGMA writable_schema = ON`);
      await storage.db.run(
        sql`UPDATE sqlite_master SET sql = 'CREATE TABLE counter (' WHERE name = 'counter'`,
      );
      await storage.db.run(sql`PRAGMA schema_version = 2147483646`);
      await storage.db.run(sql`PRAGMA writable_schema = OFF`);
    }
  } finally {
    await closeNodeStorageOwner({
      ...(node === undefined ? {} : { node }),
      runtime: { dispose: execution.close },
      ...(storage === undefined ? {} : { storage }),
      namespace,
    });
  }
  return prepared;
}

export async function connectServiceMigrationHost(
  prepared: IServiceHostPrepared,
  workerUrl: string,
) {
  const owner = await connectServiceHost(prepared, workerUrl, {
    request: prepared.request,
    userId: prepared.request.localAccountId,
    revision: prepared.revision,
    storageGeneration: 0,
    offline: await migrationOffline(prepared.request.apiUrl),
  });
  const original: IServiceNodeCommand = {
    ...incrementInput,
    claims: prepared.claims,
    payload: JSON.stringify({ authorId: prepared.claims.identity.memberId }),
    sessionIndex: 1,
    stagingOutcome: { result: 1, completedAt: '2026-10-27T00:00:00.000Z' },
  };
  return {
    retain: () => owner.receive(original),
    snapshot: () => owner.attachment.snapshot({ pendingCommands: [original] }),
    setPushPaused: (pushPaused: boolean) =>
      owner.attachment.setPushPaused({ pushPaused }),
    close: owner.close,
  };
}
