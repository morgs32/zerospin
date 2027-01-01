import { afterEach, describe, expect, expectTypeOf, it } from '@effect/vitest';
import { aggregateNodeNetwork } from '@zerospin/browser/AggregateNode/aggregateNodeNetwork';
import { AggregateNodeSynchronization } from '@zerospin/browser/AggregateNode/AggregateNodeSynchronization';
import { makeAggregateNodeDefinition } from '@zerospin/browser/AggregateNode/makeAggregateNodeDefinition';
import { makeAggregateTabJournal } from '@zerospin/browser/AggregateNode/recoverAggregateTabJournal';
import { acquireWorkerPort } from '@zerospin/browser/Node/acquireWorkerPort';
import { isNodeAdmissionBackpressure } from '@zerospin/browser/Node/isNodeAdmissionBackpressure';
import { isNodeAdmissionRejected } from '@zerospin/browser/Node/isNodeAdmissionRejected';
import { makeWorkerConnectionDiagnostics } from '@zerospin/browser/Node/makeWorkerConnectionDiagnostics';
import { makeWorkerConnections } from '@zerospin/browser/Node/makeWorkerConnections';
import {
  NodeBackendTimeoutError,
  NodeBackendUnreachableError,
  NodeFailureSchema,
  NodeStorageOwnerBusyError,
  nodeStorageUpgradeFailureCodes,
} from '@zerospin/browser/Node/NodeErrors';
import { nodeRpcErrorFor } from '@zerospin/browser/Node/nodeRpcErrorFor';
import { openActorSocket } from '@zerospin/browser/Node/openActorSocket';
import {
  publicRpcError,
  restoreRpcError,
} from '@zerospin/browser/Node/publicRpcError';
import { nodeNetworkProgram } from '@zerospin/browser/Node/runNodeNetwork';
import { selectDevelopmentStorage } from '@zerospin/browser/Node/selectDevelopmentStorage';
import { shouldResetConnectedNode } from '@zerospin/browser/Node/shouldResetConnectedNode';
import { waitForDevelopmentSystem } from '@zerospin/browser/Node/waitForDevelopmentSystem';
import { makeOutboxSubscriber } from '@zerospin/browser/outbox/makeOutboxSubscriber';
import { makeConnectedServiceConnection } from '@zerospin/browser/ServiceNode/makeConnectedServiceConnection';
import { makeServiceNodeDefinition } from '@zerospin/browser/ServiceNode/makeServiceNodeDefinition';
import type { IServiceTabJournal } from '@zerospin/browser/ServiceNode/recoverServiceTabJournal';
import type { IServiceBrowserSink } from '@zerospin/browser/ServiceNode/ServiceBrowserSessionApi';
import { serviceNodeNetwork } from '@zerospin/browser/ServiceNode/serviceNodeNetwork';
import { ServiceNodeSynchronization } from '@zerospin/browser/ServiceNode/ServiceNodeSynchronization';
import { sharedWorkerVersion } from '@zerospin/browser/sharedWorkerVersion';
import { makeStagedCommandJournal } from '@zerospin/browser/stagedCommandJournal/makeStagedCommandJournal';
import { recoverStagedCommands } from '@zerospin/browser/stagedCommandJournal/recoverStagedCommands';
import { recoverTabJournal } from '@zerospin/browser/stagedCommandJournal/tabJournal';
import { makeStandaloneAggregateConnection } from '@zerospin/browser/StandaloneNode/makeStandaloneAggregateConnection';
import { StandaloneSharedWorkerApi } from '@zerospin/browser/StandaloneNode/StandaloneSharedWorkerApi';
import { AggregateNodeCommandSchema } from '@zerospin/core/AggregateNode/AggregateNodeCommandSchema';
import { aggregateCheckpointView } from '@zerospin/core/aggregateSession/aggregateCheckpointView';
import { assertSessionClaims } from '@zerospin/core/identity/assertSessionClaims';
import { hashNodeValue, sessionKey } from '@zerospin/core/Node/sessionKey';
import type { IServiceNodeSnapshot } from '@zerospin/core/ServiceNode/ServiceNode';
import { serviceCheckpointView } from '@zerospin/core/serviceSession/serviceCheckpointView';
import type { IServiceCheckpoint } from '@zerospin/core/serviceSession/ServiceResourceChangesSchema';
import {
  encodeError,
  makeZerospinError,
  matchZerospinErrorCode,
  recognizeZerospinError,
  type IZerospinErrorJson,
} from '@zerospin/error';
import {
  newHttpBatchRpcResponse,
  newMessagePortRpcSession,
  RpcStub,
  RpcTarget,
} from 'capnweb';
import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Fiber from 'effect/Fiber';
import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';
import * as TestClock from 'effect/testing/TestClock';
import { vi } from 'vitest';

import { stubLocalStorage } from './localStorage.ts';

vi.mock(
  import('@zerospin/browser/AggregateNode/aggregateNodeNetwork'),
  async importOriginal => {
    const original = await importOriginal();
    return {
      ...original,
      aggregateNodeNetwork(...args) {
        const network = original.aggregateNodeNetwork(...args);
        return args[1].admission === undefined
          ? { ...network, register: async () => 'registered' as const }
          : network;
      },
    };
  },
);

vi.mock(import('@zerospin/browser/connectedUser'), async importOriginal => ({
  ...(await importOriginal()),
  withConnectedUserRevision: async (_revision, publish) => publish(),
}));

vi.mock('@zerospin/browser/ServiceNode/serviceSessionDiscovery', () => ({
  serviceStorageLock: (key: string) => key,
  serviceSessionDiscovery: {
    generation: async () => 0,
    publish: async (
      _revision: number,
      _generation: number,
      _key: string,
      deliver: () => void,
    ) => deliver(),
  },
}));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const local = 'https://zerospin.qrk.localhost';
const remote = 'https://backend.invalid';
const request = {
  apiUrl: local,
  publishableKey: 'never-log-this',
  systemName: 'test',
  sessionName: 'web',
};
const lock = {
  identity: { userId: { kind: 'text' } },
  identityBindings: {},
  sessionName: request.sessionName,
  models: {},
  contracts: {},
};
const actor = { actorName: 'web', actorVersion: 1 };
const aggregateRequest = {
  localAccountId: 'reader',
  ...request,
  aggregateName: 'mailbox',
  aggregateVersion: 1,
  lock: {
    ...lock,
    aggregateName: 'mailbox',
    aggregateVersion: 1,
    origin: { kind: 'actor' as const, ...actor },
  },
};
const serviceRequest = {
  localAccountId: 'member',
  ...request,
  serviceName: 'mailbox',
  serviceVersion: 1,
  lock: { ...lock, serviceName: 'mailbox', serviceVersion: 1, ...actor },
};
const claims = {
  aggregateId: 'mailbox',
  identity: { userId: 'reader' },
  identityBindings: {},
  projection: {},
};
const original = {
  id: null,
  nodeId: null,
  nodeIndex: null,
  pushIndex: null,
  sessionId: 'sesn_writer',
  sessionIndex: 1,
  commandName: 'queue',
  payload: '{}',
  contractVersion: 1,
  aggregateId: 'mailbox',
  aggregateName: 'mailbox',
  aggregateVersion: 1,
  actorName: 'web',
  actorVersion: 1,
  claims,
  sessionName: 'web',
  stagingOutcome: {
    result: null,
    completedAt: '2026-11-16T00:00:00.000Z',
  },
} as const;
const decode = Schema.decodeUnknownSync(AggregateNodeCommandSchema, {
  onExcessProperty: 'error',
});
const hash = '0'.repeat(64);
const command = {
  ...original,
  serviceName: 'mailbox',
  nodeId: 'node_one',
  nodeIndex: 2,
  sessionIndex: 2,
};
const identity = { claims };
type ISocketInputs = [
  node: AggregateNodeSynchronization['node'] &
    ServiceNodeSynchronization['node'],
  request: AggregateNodeSynchronization['request'] &
    ServiceNodeSynchronization['request'],
  authentication: AggregateNodeSynchronization['authentication'] &
    ServiceNodeSynchronization['authentication'],
  send: ServiceNodeSynchronization['sendForCurrentUser'],
  recover: ServiceNodeSynchronization['recover'],
];
const aggregateSocket = {
  family: 'aggregate',
  indexField: 'aggregateIndex',
  pushType: 'pushAggregateCommand',
  challenge: () => closed(4001, 'session-access-expired'),
  driver: (inputs: ISocketInputs, revoked: () => void) =>
    new AggregateNodeSynchronization(
      ...inputs,
      undefined,
      undefined,
      async () => revoked,
    ),
} as const;
const serviceSocket = {
  family: 'service',
  indexField: 'serviceIndex',
  pushType: 'pushServiceCommand',
  challenge: () =>
    frame({
      type: 'serviceCommandAdmissionFailed',
      pushIndex: 2,
      failure: {
        _tag: 'ZerospinError',
        code: 'session-access-expired',
        message: 'Expired',
        status: 401,
        extra: null,
      },
    }),
  driver: (inputs: ISocketInputs, revoked: () => void) =>
    new ServiceNodeSynchronization(...inputs, undefined, async () => revoked),
} as const;

const frame = (message: unknown) =>
  new MessageEvent('message', { data: JSON.stringify(message) });
const closed = (code: number, reason: string) =>
  Object.assign(new Event('close'), { code, reason });
const unavailable = () => closed(1011, 'session-access-unavailable');

function selectedFrame(
  family: 'aggregate' | 'service',
  commands: readonly object[],
) {
  if (family === 'service') {
    return {
      type: 'recovery-required',
      serviceIndex: commands.length,
      dispositionChainHash: '1'.repeat(64),
    };
  }
  const through = {
    aggregateIndex: commands.length,
    dispositionChainHash: '1'.repeat(64),
  };
  return {
    type: 'livePatch',
    from: { aggregateIndex: 0, dispositionChainHash: hash },
    through,
    view: aggregateCheckpointView(hash, through),
    delta: { upserted: [], deleted: [] },
    resolutions: [],
  };
}

function socketFixture(
  props: typeof aggregateSocket | typeof serviceSocket,
  { pushPaused = false } = {},
) {
  const { indexField } = props;
  const sent: unknown[] = [];
  const checkpoint = { [indexField]: 0, dispositionChainHash: hash };
  let serviceHead = { serviceIndex: 0, dispositionChainHash: hash };
  let installedServiceIndex = 0;
  const resume = vi.fn((socket: TestSocket) => {
    // Repeat readiness during replay to detect duplicate resumes.
    socket.dispatchEvent(frame({ type: 'ready' }));
    if (props.family === 'service') {
      socket.dispatchEvent(
        frame({ type: 'recovery-required', ...serviceHead }),
      );
    }
  });
  const opened = Promise.withResolvers<TestSocket>();
  class TestSocket extends EventTarget {
    static readonly OPEN = 1;
    static current: TestSocket;
    readyState = 0;
    rejectResourcePage = false;
    dropResourcePage = false;

    constructor(url: URL) {
      super();
      TestSocket.current = this;
      queueMicrotask(() => {
        const ticket = url.searchParams.get('ticket');
        if (ticket === 'expired') {
          this.dispatchEvent(new Event('error'));
          this.dispatchEvent(closed(1006, ''));
          return;
        }
        this.readyState = 1;
        this.dispatchEvent(new Event('open'));
        this.dispatchEvent(frame({ type: 'initializing' }));
        opened.resolve(this);
        if (ticket === 'retry') this.dispatchEvent(frame({ type: 'ready' }));
      });
    }

    send(data: string) {
      const message = JSON.parse(data);
      if (message.type === 'resume') {
        queueMicrotask(() => resume(this));
      } else if (message.type === 'readResourceChanges') {
        if (this.dropResourcePage) {
          this.dropResourcePage = false;
          return;
        }
        if (this.rejectResourcePage) {
          this.rejectResourcePage = false;
          queueMicrotask(() =>
            this.dispatchEvent(
              frame(
                props.family === 'aggregate'
                  ? { type: 'recovery-required' }
                  : {
                      type: 'recovery-failed',
                      failure: {
                        _tag: 'ZerospinError',
                        code: 'node-checkpoint-conflict',
                        message: 'Checkpoint conflict',
                        status: null,
                        extra: null,
                      },
                    },
              ),
            ),
          );
          return;
        }
        const aggregateCheckpoint = {
          aggregateIndex: 0,
          dispositionChainHash: hash,
        };
        queueMicrotask(() =>
          this.dispatchEvent(
            frame({
              type: 'resourcePage',
              page: {
                checkpoint:
                  props.family === 'aggregate'
                    ? aggregateCheckpoint
                    : serviceHead,
                cursor: null,
                view:
                  props.family === 'aggregate'
                    ? aggregateCheckpointView(hash, aggregateCheckpoint)
                    : serviceCheckpointView(hash, serviceHead) + '0'.repeat(64),
                rows: [],
              },
            }),
          ),
        );
      } else if (message.type === 'readPushResolutions') {
        queueMicrotask(() =>
          this.dispatchEvent(
            frame({
              type: 'pushResolutions',
              ...(props.family === 'aggregate'
                ? {
                    resolutions: [],
                    through: message.through,
                    hasMore: false,
                  }
                : {
                    page: {
                      resolutions: [],
                      through: message.through,
                      hasMore: false,
                    },
                  }),
            }),
          ),
        );
      } else if (message.type === 'follow') {
        queueMicrotask(() => this.dispatchEvent(frame({ type: 'following' })));
      } else {
        sent.push(message);
      }
    }

    close() {
      this.readyState = 3;
    }
  }
  vi.stubGlobal('WebSocket', TestSocket);
  const state = {
    synchronization: 'offline',
    failure: null,
    blockedWork: false,
    admissionRejection: null,
  };
  const metadata = {
    nodeId: command.nodeId,
    ...checkpoint,
    admittedThroughPushIndex: 1,
  };
  const admitted = vi.fn();
  const admissionRejected = vi.fn();
  const requiresConfirmedSnapshot = vi.fn(() => false);
  const installedPage = vi.fn();
  const receiveCommand = vi.fn(async (..._commands: unknown[]) => {
    metadata.admittedThroughPushIndex = 2;
  });
  const node = {
    authenticated: async () => {},
    definition: { identity, lock: aggregateRequest.lock },
    requiresConfirmedSnapshot,
    admissionRejected,
    reconcile: async (
      attachment: Parameters<
        AggregateNodeSynchronization['node']['reconcile']
      >[0],
      serviceCheckpoint?: IServiceCheckpoint,
    ) => {
      if (serviceCheckpoint) serviceHead = serviceCheckpoint;
      const page = await attachment.readResourceChanges({ afterIndex: null });
      await attachment.readPushResolutions({
        afterPushIndex: 0,
        through:
          serviceCheckpoint?.serviceIndex ??
          page.checkpoint?.aggregateIndex ??
          0,
      });
      if (
        serviceCheckpoint &&
        serviceCheckpoint.serviceIndex > installedServiceIndex
      ) {
        await receiveCommand(serviceCheckpoint);
        installedServiceIndex = serviceCheckpoint.serviceIndex;
        Object.assign(metadata, serviceCheckpoint);
      }
      installedPage(page);
      requiresConfirmedSnapshot.mockReturnValue(false);
    },
    receiveRange: async (
      _attachment: unknown,
      live: { range: { through: object } },
    ) => {
      await receiveCommand(live);
      Object.assign(metadata, live.range.through);
    },
    status: () => state,
    connectionState: (value: string) => {
      state.synchronization = value;
    },
    synchronizationProgress: async () => ({
      identity,
      metadata,
      outcomeIndex: 0,
      nodeIndex: 1,
      pushIndex: 1,
      confirmedView: hash,
    }),
    nextPush: async (manual = false) =>
      pushPaused && !manual
        ? null
        : { ...command, pushIndex: metadata.admittedThroughPushIndex + 1 },
    receiveCommand,
    admitted,
  } as unknown as ConstructorParameters<
    typeof AggregateNodeSynchronization
  >[0] &
    ConstructorParameters<typeof ServiceNodeSynchronization>[0];
  const request = {
    ...aggregateRequest,
    serviceName: 'mailbox',
    serviceVersion: 1,
    apiUrl: remote,
    lock: { ...aggregateRequest.lock, ...serviceRequest.lock },
  };
  const authenticate = vi.fn(async () => ({
    identity,
    ticket: 'retry',
  }));
  const authentication = {
    authenticate,
    clear: () => {},
  } as unknown as ConstructorParameters<
    typeof AggregateNodeSynchronization
  >[2] &
    ConstructorParameters<typeof ServiceNodeSynchronization>[2];
  const recover = vi.fn(async () => true);
  const revoked = vi.fn();
  const sendForCurrentUser = vi.fn(async (send: () => void) => send());
  const driver = props.driver(
    [node, request, authentication, sendForCurrentUser, recover],
    revoked,
  );

  return {
    driver,
    sendForCurrentUser,
    requiresConfirmedSnapshot,
    installedPage,
    state,
    TestSocket,
    opened: opened.promise,
    sent,
    resume,
    checkpoint,
    selected: {
      id: 'cmd_account_019e0010-1234-7800-8000-000000000001',
      commandName: original.commandName,
      [indexField]: 1,
      dispositionChainHash: hash,
      delta: { upserted: [], deleted: [] },
      failure: null,
    },
    receiveCommand,
    admitted,
    admissionRejected,
    authenticate,
    recover,
    revoked,
  };
}

describe('Node network errors', () => {
  it('repairs a required Aggregate view without dropping or pushing past a retained refusal', async () => {
    const fixture = socketFixture(aggregateSocket);
    const refusal = { failure: { code: 'command-admission-grant-invalid' } };
    Object.assign(fixture.state, {
      blockedWork: true,
      admissionRejection: refusal,
      failure: refusal.failure,
    });
    fixture.requiresConfirmedSnapshot.mockReturnValue(true);
    try {
      await fixture.driver.resume();
      expect(fixture.installedPage).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          checkpoint: { aggregateIndex: 0, dispositionChainHash: hash },
        }),
      );
      expect(fixture.state.admissionRejection).toBe(refusal);
      expect(fixture.state.blockedWork).toBe(true);
      expect(fixture.sent).toEqual([]);
    } finally {
      await fixture.driver.stop();
    }
  });

  it.effect.each([
    'node-producer-not-registered',
    'node-state-required',
    'node-checkpoint-conflict',
  ])('propagates %s as a typed ordered push refusal', code =>
    Effect.gen(function* () {
      const { driver, sent } = socketFixture(aggregateSocket);
      driver.node.nextPush = async () => {
        throw makeZerospinError(code);
      };
      driver.resumeProgram = () => Effect.void;
      const exit = yield* Effect.exit(driver.pushProgram());
      expect(Exit.isFailure(exit)).toBe(true);
      if (Exit.isFailure(exit)) {
        expect(Cause.hasFails(exit.cause)).toBe(true);
        expect(Cause.hasDies(exit.cause)).toBe(false);
        expect(Cause.squash(exit.cause)).toMatchObject({ code });
      }
      expect(sent).toEqual([]);
      yield* Effect.promise(() => driver.stop());
    }),
  );

  it('keeps the Service Node on renewal but rejects a different verified identity', async () => {
    const initial = {
      identity: { userId: 'member' },
      identityBindings: {},
      expiresAt: 1,
    };
    const renewed = { ...initial, expiresAt: 2 };
    const moved = { ...renewed, identity: { userId: 'other' } };
    const key = async (claims: typeof initial) =>
      sessionKey(
        (await makeServiceNodeDefinition(serviceRequest, claims)).identity,
      );
    assertSessionClaims(initial, renewed);
    const { lock, localAccountId, ...configuration } = serviceRequest;
    const retained = await sessionKey({
      ...configuration,
      ...actor,
      claims: initial,
      definitionHash: await hashNodeValue(lock),
    });
    expect(localAccountId).toBe(initial.identity.userId);
    expect(await key(renewed)).toBe(retained);
    expect(await key(moved)).not.toBe(await key(initial));
    expect(() => assertSessionClaims(initial, moved)).toThrow(
      expect.objectContaining({ code: 'session-claims-mismatch' }),
    );
  });

  it.each([
    {
      name: 'Aggregate',
      network: (apiUrl: string) =>
        aggregateNodeNetwork(
          { ...aggregateRequest, apiUrl },
          { admission: { aggregateId: claims.aggregateId, credentials: {} } },
          claims,
        ),
    },
    {
      name: 'Service',
      network: (apiUrl: string) =>
        serviceNodeNetwork(
          { ...serviceRequest, apiUrl },
          { admission: { credentials: {} }, boundClaims: claims },
        ),
    },
  ])(
    'registers $name producers through the authorized Session',
    async ({ name, network }) => {
      const registrations = new Set<string>();
      const admissions = vi.fn();
      class Session extends RpcTarget {
        registerNode(input: {
          args: readonly [{ nodeId: string; create: boolean }];
        }) {
          const { nodeId, create } = input.args[0];
          admissions(input.args[0]);
          if (create) registrations.add(nodeId);
          return {
            link: null,
            result: {
              _tag: 'Success' as const,
              success: registrations.has(nodeId) ? 'registered' : 'missing',
            },
          };
        }
      }
      class Admitted extends RpcTarget {
        authorize(selection: unknown) {
          selected(selection);
          return new Session();
        }
      }
      class Owner extends RpcTarget {
        admit() {
          return new Admitted();
        }
      }
      class AuthenticatedActor extends RpcTarget {
        openSession(selection: unknown) {
          selected(selection);
          return new Session();
        }
      }
      class Aggregate extends RpcTarget {
        authenticate() {
          return new AuthenticatedActor();
        }
      }
      class Gateway extends RpcTarget {
        aggregate() {
          return new Aggregate();
        }

        service() {
          return new Owner();
        }
      }
      vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) =>
        newHttpBatchRpcResponse(new Request(input, init), new Gateway()),
      );

      const selected = vi.fn();
      const current = network(local);
      expect(await current.register('node_test', false)).toBe('missing');
      expect(await current.register('node_test', true, 'history')).toBe(
        'registered',
      );
      expect(await current.register('node_test', false)).toBe('registered');
      expect(await network(remote).register('node_test', true)).toBe(
        name === 'Aggregate' ? 'registered' : 'not-local',
      );
      expect(admissions).toHaveBeenCalledTimes(name === 'Aggregate' ? 4 : 3);
      expect(admissions).toHaveBeenNthCalledWith(2, {
        nodeId: 'node_test',
        create: true,
        developmentHistoryId: 'history',
      });
      expect(selected).toHaveBeenCalledWith(
        expect.objectContaining({ expectedClaims: claims }),
      );
    },
  );

  it.each([
    [4003, 'session-access-revoked'],
    [1011, 'session-access-unavailable'],
  ] as const)(
    'reports an initial %i close as %s before fetching a snapshot',
    async (code, reason) => {
      class ClosedSocket extends EventTarget {
        constructor() {
          super();
          queueMicrotask(() => this.dispatchEvent(closed(code, reason)));
        }

        close() {
          /* The server already closed the test transport. */
        }
      }
      vi.stubGlobal('WebSocket', ClosedSocket);
      const refresh = vi.fn(async () => 'ticket');
      await expect(
        openActorSocket(
          'https://example.test',
          'ws-aggregate-session-commands',
          refresh,
          new AbortController().signal,
          'first',
        ),
      ).rejects.toMatchObject({ code: reason });
      expect(refresh).not.toHaveBeenCalled();
    },
  );

  it.each([aggregateSocket, serviceSocket])(
    'waits for durable $family refusal before closing the socket and skips storage recovery',
    async socket => {
      const { driver, TestSocket, sent, admissionRejected, recover } =
        socketFixture(socket);
      const held = Promise.withResolvers<void>();
      admissionRejected.mockReturnValue(held.promise);
      try {
        await driver.resume();
        await vi.waitFor(() => expect(sent).toHaveLength(1));
        const connection = TestSocket.current;
        const failure = {
          _tag: 'ZerospinError',
          code: 'command-admission-grant-invalid',
          message: 'Grant invalid',
          status: null,
          extra: null,
        };
        connection.dispatchEvent(
          frame({
            type: socket.family + 'CommandAdmissionFailed',
            pushIndex: 2,
            failure,
          }),
        );
        await vi.waitFor(() =>
          expect(admissionRejected).toHaveBeenCalledWith({
            sessionId: command.sessionId,
            sessionIndex: command.sessionIndex,
            commandName: command.commandName,
            failure,
          }),
        );
        expect(connection.readyState).toBe(TestSocket.OPEN);
        held.resolve();
        await vi.waitFor(() => expect(connection.readyState).toBe(3));
        expect(recover).not.toHaveBeenCalled();
      } finally {
        held.resolve();
        await driver.stop();
      }
    },
  );

  it.each(
    [aggregateSocket, serviceSocket].flatMap(socket =>
      ['rpc-envelope-invalid', 'command-admission-release-unavailable'].map(
        code => ({ socket, family: socket.family, code }),
      ),
    ),
  )('keeps $family admission uncertain on $code', async ({ socket, code }) => {
    const { driver, TestSocket, sent, admissionRejected, recover } =
      socketFixture(socket);
    try {
      await driver.resume();
      await vi.waitFor(() => expect(sent).toHaveLength(1));
      const connection = TestSocket.current;
      connection.dispatchEvent(
        frame({
          type: socket.family + 'CommandAdmissionFailed',
          pushIndex: 2,
          failure: {
            _tag: 'ZerospinError',
            code,
            message: 'Invalid reply',
            status: null,
            extra: null,
          },
        }),
      );
      await vi.waitFor(() => expect(connection.readyState).toBe(3));
      expect(admissionRejected).not.toHaveBeenCalled();
      expect(recover).not.toHaveBeenCalled();
    } finally {
      await driver.stop();
    }
  });

  it('reconnects ServiceNode from its installed view after losing a live page reply', async () => {
    const { driver, TestSocket, state, receiveCommand, recover, resume } =
      socketFixture(serviceSocket, { pushPaused: true });
    try {
      await driver.resume();
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const first = TestSocket.current;
      first.dropResourcePage = true;
      first.dispatchEvent(
        frame({
          type: 'recovery-required',
          serviceIndex: 1,
          dispositionChainHash: '1'.repeat(64),
        }),
      );
      await vi.advanceTimersByTimeAsync(15_000);
      expect(state.synchronization).toBe('offline');
      expect(receiveCommand).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(3_000);
      expect(TestSocket.current).not.toBe(first);
      expect(resume).toHaveBeenCalledTimes(2);
      expect(receiveCommand).toHaveBeenCalledOnce();
      expect(state.synchronization).toBe('online');
      expect(recover).not.toHaveBeenCalled();
    } finally {
      await driver.stop();
    }
  });

  // 1. Reuse the refreshed socket. 2. Receive a batch before admission. 3. Force repair after a duplicate.
  it.each([aggregateSocket, serviceSocket])(
    'orders $family pushes across a batch, duplicate admission and checkpoint conflict',
    async props => {
      const { family, indexField, pushType } = props;
      const setup = socketFixture(props);
      const { driver, sent, admitted } = setup;
      try {
        const ticket = vi.fn(async () => 'ticket');
        const opening = openActorSocket(
          remote,
          `ws-${family}-session-commands`,
          ticket,
          new AbortController().signal,
          'expired',
        );
        const first = await setup.opened;
        // 1 — Give synchronization the already authenticated socket.
        expect(sent).toEqual([]);
        first.dispatchEvent(frame({ type: 'ready' }));
        using ready = await opening;
        const initial = { identity, ticket: 'ticket', readySocket: ready };
        setup.authenticate.mockResolvedValueOnce(initial);
        await driver.resume();
        expect(setup.TestSocket.current).toBe(first);
        expect(ticket).toHaveBeenCalledTimes(1);

        expect(setup.resume).toHaveBeenCalledTimes(1);
        await vi.waitFor(() =>
          expect(sent).toMatchObject([
            {
              type: pushType,
              command: {
                nodeId: 'node_one',
                pushIndex: 2,
                sessionId: command.sessionId,
                sessionIndex: command.sessionIndex,
              },
            },
          ]),
        );
        // 2 — The selected command arrives before the matching admission reply.
        const commands = [
          { ...setup.selected, pushIndex: 2 },
          {
            id: 'cmd_account_019e0010-1234-7800-8000-000000000002',
            commandName: 'edit',
            [indexField]: 2,
            dispositionChainHash: '1'.repeat(64),
            delta: { upserted: [], deleted: [] },
            failure: null,
          },
        ];

        first.dispatchEvent(frame(selectedFrame(family, commands)));
        await vi.waitFor(() =>
          expect(setup.receiveCommand).toHaveBeenCalledExactlyOnceWith(
            ...(family === 'aggregate'
              ? [expect.objectContaining({ range: expect.any(Object) })]
              : [{ serviceIndex: 2, dispositionChainHash: '1'.repeat(64) }]),
          ),
        );
        expect(admitted).not.toHaveBeenCalled();
        expect(sent).toHaveLength(1);
        const admission = {
          type: `${family}CommandAdmission`,
          admission: { _tag: 'Admitted', id: commands[0]!.id },
          pushIndex: 2,
        };
        first.dispatchEvent(frame(admission));
        await vi.waitFor(() =>
          expect(sent[1]).toMatchObject({ command: { pushIndex: 3 } }),
        );
        expect(admitted).toHaveBeenCalledExactlyOnceWith(
          admission,
          expect.any(Function),
        );
        first.dispatchEvent(
          frame({ ...admission, admission: { _tag: 'AlreadyAdmitted' } }),
        );
        await vi.waitFor(() => expect(admitted).toHaveBeenCalledTimes(2));
        expect(sent).toHaveLength(2);
        expect(setup.state.synchronization).toBe('online');
        // 3 — A failed recovery leaves the next push uncertain.
        first.rejectResourcePage = true;
        first.dispatchEvent(
          frame(
            family === 'aggregate'
              ? { type: 'recovery-required' }
              : {
                  type: 'recovery-required',
                  serviceIndex: 2,
                  dispositionChainHash: '1'.repeat(64),
                },
          ),
        );
        await vi.waitFor(() =>
          expect(setup.recover).toHaveBeenCalledWith(
            expect.objectContaining({ code: 'node-checkpoint-conflict' }),
            'node_one',
          ),
        );
      } finally {
        await driver.stop();
      }
    },
  );

  it.each([aggregateSocket, serviceSocket])(
    'blocks a live $family push on revocation without resetting',
    async socket => {
      const { driver, TestSocket, state, sent, revoked, recover } =
        socketFixture(socket);
      try {
        await driver.resume();
        await vi.waitFor(() => expect(sent).toHaveLength(1));
        TestSocket.current.dispatchEvent(
          closed(4003, 'session-access-revoked'),
        );
        await vi.waitFor(() => expect(revoked).toHaveBeenCalledTimes(1));
        expect(state.synchronization).toBe('blocked');
        expect(recover).not.toHaveBeenCalled();
        expect(sent).toHaveLength(1);
      } finally {
        await driver.stop();
      }
    },
  );

  const identityTicket = (expiresAt: number | null) => ({
    ticket: 'retry',
    identity: {
      claims: expiresAt === null ? claims : { ...claims, expiresAt },
    },
    openProof: { expiresAt, signature: 'service-open' },
    renewal: { openProof: { expiresAt, signature: 'team-open' } },
  });
  describe.each([aggregateSocket, serviceSocket])('$family renewal', socket => {
    it('withholds queued command delivery at the verified deadline', async () => {
      const {
        driver,
        TestSocket,
        authenticate,
        receiveCommand,
        state,
        selected,
      } = socketFixture(socket, { pushPaused: true });
      const deadline = 4102444800000;
      authenticate.mockImplementation(async () => identityTicket(deadline));
      vi.useFakeTimers({
        now: deadline - 1,
        toFake: ['Date', 'setTimeout', 'clearTimeout'],
      });
      const applying = Promise.withResolvers<void>();
      receiveCommand.mockImplementationOnce(() => applying.promise);
      try {
        await driver.resume();
        TestSocket.current.dispatchEvent(
          frame(selectedFrame(socket.family, [selected])),
        );
        await vi.advanceTimersByTimeAsync(0);
        expect(receiveCommand).toHaveBeenCalledExactlyOnceWith(
          socket.family === 'aggregate'
            ? expect.objectContaining({ range: expect.any(Object) })
            : { serviceIndex: 1, dispositionChainHash: '1'.repeat(64) },
        );

        // The second frame arrives in time but cannot be applied until expiry.
        TestSocket.current.dispatchEvent(
          frame(
            selectedFrame(socket.family, [
              {
                ...selected,
                id: 'cmd_account_019e0010-1234-7800-8000-000000000002',
                [socket.indexField]: 2,
                pushIndex: 2,
              },
            ]),
          ),
        );
        vi.setSystemTime(deadline);
        applying.resolve();
        await vi.advanceTimersByTimeAsync(3000);
        expect(receiveCommand).toHaveBeenCalledTimes(1);
        expect(state.synchronization).toBe('offline');
        expect(authenticate).toHaveBeenCalledTimes(2);
      } finally {
        applying.resolve();
        await driver.stop();
      }
    });

    it('renews before sending if the account check crosses expiry', async () => {
      const { driver, authenticate, sendForCurrentUser, sent } =
        socketFixture(socket);
      const deadline = 4102444800000;
      vi.useFakeTimers({
        now: deadline - 1,
        toFake: ['Date', 'setTimeout', 'clearTimeout'],
      });
      authenticate
        .mockResolvedValueOnce(identityTicket(deadline))
        .mockResolvedValue(identityTicket(deadline + 60_000));
      sendForCurrentUser.mockImplementationOnce(async send => {
        vi.setSystemTime(deadline);
        send();
      });
      try {
        await driver.resume();
        await vi.advanceTimersByTimeAsync(0);
        expect(authenticate).toHaveBeenCalledTimes(2);
        expect(sent).toMatchObject([
          { command: { nodeId: 'node_one', pushIndex: 2 } },
        ]);
      } finally {
        await driver.stop();
      }
    });

    it('refuses an expired ticket before replay after an outage', async () => {
      const { driver, TestSocket, authenticate, resume, state } = socketFixture(
        socket,
        { pushPaused: true },
      );
      const deadline = 4102444800000;
      vi.useFakeTimers({
        now: deadline - 1,
        toFake: ['Date', 'setTimeout', 'clearTimeout'],
      });
      authenticate.mockImplementation(async () => identityTicket(deadline));
      try {
        await driver.resume();
        TestSocket.current.dispatchEvent(unavailable());
        await vi.advanceTimersByTimeAsync(6000);
        expect(authenticate).toHaveBeenCalledTimes(2);
        expect(resume).toHaveBeenCalledTimes(1);
        expect(state.synchronization).toBe('offline');
      } finally {
        await driver.stop();
      }
    });

    // 1. Interrupt a pending push and fail ticket renewal. 2. Restore the Gateway.
    it.each([
      {
        session: 'timed',
        retryDelay: 0,
        expiresAt: 4102444800000,
        renewed: 4102444860000,
        disconnect: () => closed(4001, 'session-access-expired'),
      },
      {
        session: 'untimed',
        retryDelay: 3000,
        expiresAt: null,
        renewed: null,
        disconnect: unavailable,
      },
    ])(
      'retries the $session original when renewal cannot reach the Gateway',
      async ({ expiresAt, renewed, disconnect, retryDelay }) => {
        const { driver, TestSocket, authenticate, sent, state } =
          socketFixture(socket);
        authenticate
          .mockResolvedValueOnce(identityTicket(expiresAt))
          .mockRejectedValueOnce(
            NodeBackendUnreachableError.make({
              extra: { endpoint: remote, operation: 'createWebSocketTicket' },
            }),
          )
          .mockResolvedValue(identityTicket(renewed));
        try {
          await driver.resume();
          await vi.waitFor(() => expect(sent).toHaveLength(1));
          vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

          // 1 — An expiry challenge can renew immediately. An outage backs off.
          TestSocket.current.dispatchEvent(disconnect());
          await vi.advanceTimersByTimeAsync(retryDelay);
          expect(state.synchronization).toBe('offline');
          expect(sent).toHaveLength(1);

          // 2 — Retry the same original after the Gateway recovers.
          await vi.advanceTimersByTimeAsync(3000);
          expect(sent).toEqual([sent[0], sent[0]]);
        } finally {
          await driver.stop();
        }
      },
    );
  });
  // 1. Queue a Session decision behind delivery. 2. Time out the push before processing that decision.
  it.each([
    { ...aggregateSocket, decision: 'expiry', revocations: 0 },
    {
      ...aggregateSocket,
      decision: 'revocation',
      revocations: 1,
      challenge: () => closed(4003, 'session-access-revoked'),
    },
    { ...serviceSocket, decision: 'expiry', revocations: 0 },
    {
      ...serviceSocket,
      decision: 'revocation',
      revocations: 1,
      challenge: () =>
        frame({
          type: 'serviceCommandAdmissionFailed',
          pushIndex: 2,
          failure: {
            _tag: 'ZerospinError',
            code: 'session-access-revoked',
            message: 'Revoked',
            status: 403,
            extra: null,
          },
        }),
    },
  ])(
    'honors queued $family $decision after the admission timeout',
    async socket => {
      const {
        driver,
        TestSocket,
        authenticate,
        sent,
        receiveCommand,
        selected,
        revoked,
        recover,
      } = socketFixture(socket);
      authenticate
        .mockResolvedValueOnce(identityTicket(4102444800000))
        .mockResolvedValue(identityTicket(4102444860000));
      const applying = Promise.withResolvers<void>();
      receiveCommand.mockImplementationOnce(() => applying.promise);
      try {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const pushed = expect(driver.push()).rejects.toMatchObject({
          code: 'node-admission-uncertain',
        });
        await vi.advanceTimersByTimeAsync(0);
        expect(sent).toHaveLength(1);

        // 1 — The reply belongs to the current position, after an unrelated publication.
        TestSocket.current.dispatchEvent(
          frame(selectedFrame(socket.family, [selected])),
        );
        TestSocket.current.dispatchEvent(socket.challenge());

        // 2 — Only the caller's wait has ended. The queued decision still belongs to this socket.
        await vi.advanceTimersByTimeAsync(15_000);
        await pushed;
        expect(receiveCommand).toHaveBeenCalledTimes(1);
        // A focus event cannot discard this socket's queued Session decision.
        const focused = driver.resume();
        await vi.advanceTimersByTimeAsync(0);
        expect(authenticate).toHaveBeenCalledTimes(1);
        applying.resolve();
        await vi.advanceTimersByTimeAsync(3000);
        await focused;
        expect(revoked).toHaveBeenCalledTimes(socket.revocations);
        expect(sent).toEqual(
          socket.revocations ? [sent[0]] : [sent[0], sent[0]],
        );
        expect(recover).not.toHaveBeenCalled();
      } finally {
        applying.resolve();
        await driver.stop();
      }
    },
  );

  // 1. Challenge a manual push while paused. 2. Renew and admit only that position.
  it.each([aggregateSocket, serviceSocket])(
    'retries the challenged $family manual push without unpausing delivery',
    async socket => {
      const { driver, TestSocket, authenticate, sent } = socketFixture(socket, {
        pushPaused: true,
      });
      authenticate
        .mockResolvedValueOnce(identityTicket(4102444800000))
        .mockResolvedValue(identityTicket(4102444860000));

      // 1 — The caller requests one command. Automatic delivery is paused.
      try {
        const pushed = driver.push(true);
        await vi.waitFor(() => expect(sent).toHaveLength(1));
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        TestSocket.current.dispatchEvent(socket.challenge());

        // 2 — Complete the original request on the renewed socket.
        await vi.advanceTimersByTimeAsync(3000);
        expect(sent).toEqual([sent[0], sent[0]]);
        TestSocket.current.dispatchEvent(
          frame({
            type: `${socket.family}CommandAdmission`,
            admission: {
              _tag: 'Admitted',
              id: 'cmd_account_019e0010-1234-7800-8000-000000000001',
            },
            pushIndex: 2,
          }),
        );
        expect(await pushed).toEqual({ status: 'pushed' });
        expect(sent).toHaveLength(2);
      } finally {
        await driver.stop();
      }
    },
  );

  // 1. Challenge a manual push. 2. Replay its outcome while the next original stays paused.
  it.each([aggregateSocket, serviceSocket])(
    'leaves the next position paused when replay covers a manual $family push',
    async socket => {
      const {
        driver,
        TestSocket,
        authenticate,
        sent,
        resume,
        receiveCommand,
        selected,
      } = socketFixture(socket, { pushPaused: true });
      authenticate
        .mockResolvedValueOnce(identityTicket(4102444800000))
        .mockResolvedValue(identityTicket(4102444860000));

      // 1 — Expiry races the reply for position two.
      try {
        const pushed = driver.push(true);
        await vi.waitFor(() => expect(sent).toHaveLength(1));
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        resume.mockImplementationOnce(connection => {
          if (socket.family === 'aggregate') {
            void receiveCommand();
            return;
          }
          connection.dispatchEvent(
            frame(
              selectedFrame(socket.family, [{ ...selected, pushIndex: 2 }]),
            ),
          );
        });

        // 2 — The next eligible manual position is three. It needs its own request.
        TestSocket.current.dispatchEvent(socket.challenge());
        await vi.advanceTimersByTimeAsync(0);
        expect(sent).toHaveLength(1);
        expect(await pushed).toEqual({ status: 'empty' });
      } finally {
        await driver.stop();
      }
    },
  );

  // 1. Reconnect with an expired credential. 2. Resume with the original untimed identity.
  it('can resume an untimed Session after an expired credential', async () => {
    const { driver, TestSocket, authenticate, sent, state } =
      socketFixture(aggregateSocket);
    authenticate
      .mockResolvedValueOnce(identityTicket(null))
      .mockRejectedValueOnce(makeZerospinError('session-access-expired'))
      .mockResolvedValue(identityTicket(null));
    try {
      await driver.resume();
      await vi.waitFor(() => expect(sent).toHaveLength(1));
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

      // 1 — The rejected credential cannot set a deadline on this Session.
      TestSocket.current.dispatchEvent(unavailable());
      await vi.advanceTimersByTimeAsync(60_000);
      expect(state.synchronization).toBe('offline');
      expect(authenticate).toHaveBeenCalledTimes(2);
      expect(sent).toHaveLength(1);

      // 2 — A valid untimed credential can still authorize the original.
      await driver.resume();
      await vi.advanceTimersByTimeAsync(0);
      expect(sent).toEqual([sent[0], sent[0]]);
    } finally {
      await driver.stop();
    }
  });

  // 1. Repeat the challenged deadline. 2. Explicitly resume with a later one.
  it.each([aggregateSocket, serviceSocket])(
    '$family waits for a later deadline after a challenge even when the ticket repeats',
    async socket => {
      const { driver, TestSocket, authenticate, sent, state } =
        socketFixture(socket);
      authenticate.mockResolvedValue(identityTicket(4102444800000));
      try {
        await driver.resume();
        await vi.waitFor(() => expect(sent).toHaveLength(1));
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

        // 1 — The deadline looks valid locally but the socket already expired.
        TestSocket.current.dispatchEvent(
          closed(4001, 'session-access-expired'),
        );
        await vi.advanceTimersByTimeAsync(60_000);
        expect(state.synchronization).toBe('offline');
        expect(authenticate).toHaveBeenCalledTimes(2);
        expect(sent).toHaveLength(1);

        // 2 — A later ticket permits the original to resume.
        authenticate.mockResolvedValue(identityTicket(4102444860000));
        await driver.resume();
        await vi.advanceTimersByTimeAsync(0);
        expect(sent).toEqual([sent[0], sent[0]]);
      } finally {
        await driver.stop();
      }
    },
  );

  // 1. Fail the upgraded socket. 2. Revoke the next ticket before the push can resume.
  it.each([aggregateSocket, serviceSocket])(
    'blocks the $family push when an upgrade recheck revokes access',
    async socket => {
      const setup = socketFixture(socket);
      const { driver, sent, state } = setup;
      try {
        await driver.resume();
        await vi.waitFor(() => expect(sent).toHaveLength(1));
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        // 1 — The first retry reaches the server but cannot open a socket.
        setup.authenticate.mockResolvedValueOnce({
          identity,
          ticket: 'expired',
        });
        setup.TestSocket.current.dispatchEvent(unavailable());
        await vi.advanceTimersByTimeAsync(3000);
        expect(state.synchronization).toBe('offline');
        expect(setup.revoked).not.toHaveBeenCalled();
        // 2 — The recheck now has an authoritative answer.
        setup.authenticate.mockRejectedValueOnce(
          makeZerospinError('session-access-revoked'),
        );
        await vi.advanceTimersByTimeAsync(3000);
        expect(setup.revoked).toHaveBeenCalledTimes(1);
        expect(state.synchronization).toBe('blocked');
        expect(setup.resume).toHaveBeenCalledTimes(1);
        expect(sent).toHaveLength(1);
        expect(setup.recover).not.toHaveBeenCalled();
      } finally {
        await driver.stop();
      }
    },
  );

  // 1. Lose access during upgrade and refresh. 2. Interrupt replay, then reconnect.
  it('retries the same push after unavailable access during upgrade, refresh and replay', async () => {
    const setup = socketFixture(aggregateSocket);
    const { driver, sent, state } = setup;
    try {
      await driver.resume();
      await vi.waitFor(() => expect(sent).toHaveLength(1));
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      // 1 — Neither failure authorizes a reset.
      setup.authenticate.mockResolvedValueOnce({ identity, ticket: 'expired' });
      setup.TestSocket.current.dispatchEvent(unavailable());
      await vi.advanceTimersByTimeAsync(3000);
      expect(state.synchronization).toBe('offline');
      expect(setup.revoked).not.toHaveBeenCalled();
      setup.authenticate.mockRejectedValueOnce(
        makeZerospinError('session-access-unavailable'),
      );
      // 2 — Replay also fails before the same push can resume.
      setup.resume.mockImplementationOnce(socket => {
        socket.dispatchEvent(unavailable());
      });
      await vi.advanceTimersByTimeAsync(6000);
      expect(state.synchronization).toBe('offline');
      expect(sent).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(3000);
      expect(state.synchronization).toBe('online');
      expect(setup.resume).toHaveBeenCalledTimes(3);
      expect(sent).toEqual([sent[0], sent[0]]);
      expect(setup.admissionRejected).not.toHaveBeenCalled();
      expect(setup.recover).not.toHaveBeenCalled();
      expect(setup.revoked).not.toHaveBeenCalled();
    } finally {
      await driver.stop();
    }
  });

  // 1. Drain the journal twice. 2. Partition and commit. 3. Replace a sibling before the next drain.
  it.effect(
    'submits each recovered original once and keeps its journal until installation',
    () =>
      Effect.gen(function* () {
        stubLocalStorage();
        const sent: number[] = [];
        const subscriber = makeOutboxSubscriber({
          schema: AggregateNodeCommandSchema,
          check: () => {},
          receive: async rows => {
            sent.push(rows[0]!.sessionIndex);
            if (sent.length > 3) throw new Error('Repeated handoff');
          },
        });
        const recovery = recoverStagedCommands({
          prefix: 'aggregate',
          sessionId: 'sesn_reader',
          identityKey: () => 'owner',
          decode,
          resolutionIndex: (resolution: {
            id: string;
            commandName: string;
            aggregateIndex: number;
          }) => resolution.aggregateIndex,
          attachment: () => ({
            subscriber: async () => subscriber,
            isCurrent: () => true,
          }),
          isActive: () => true,
        });
        // 1 — Start with no recovered work, then observe a write from another Session.
        recovery.bind('node_one');
        yield* recovery.drain;
        expect(sent).toEqual([]);
        const journal = makeStagedCommandJournal({
          prefix: 'aggregate',
          identityKey: 'owner',
          nodeId: 'node_one',
          decode,
        });

        journal.write(original);
        const second = { ...original, sessionIndex: 2 };
        journal.write(second);
        expect(recovery.journalChanged('unrelated')).toBe(false);
        expect(recovery.journalChanged(`${journal.key}changed`)).toBe(true);
        yield* recovery.drain;
        yield* recovery.drain;
        expect(sent).toEqual([1, 2]);

        const pending = [original, second];
        expect(journal.read()).toEqual(pending);
        expect(recovery.prepareSubscriptionCommands()).toEqual(pending);

        // 2 — Node positions are shared across originating Sessions.
        const allocation = {
          sessionId: 'sesn_writer' as const,
          sessionIndex: 1,
          commandName: 'queue',
          nodeId: 'node_one',
          nodeIndex: 1,
          pushIndex: 1,
          resolution: null,
        };
        const checkpoint = {
          nodeIndex: 2,
          pushIndex: 2,
          checkpointIndex: 0,
          outcomeIndex: 0,
          installed: undefined,
        };

        const otherNode = {
          ...allocation,
          sessionIndex: 2,
          nodeId: 'node_other',
          nodeIndex: 2,
          pushIndex: 2,
        };
        for (const [name, competing] of [
          ['same Session', { ...allocation, sessionIndex: 2 }],
          ['live Session', { ...allocation, sessionId: 'sesn_reader' }],
          ['different producer', otherNode],
        ] as const) {
          const exit = yield* Effect.exit(
            recovery.partition({
              coverage: [allocation, competing],
              checkpoint,
            }),
          );
          expect(Exit.isFailure(exit), name).toBe(true);
          if (Exit.isFailure(exit)) {
            expect(Cause.hasDies(exit.cause), name).toBe(false);
            expect(Cause.squash(exit.cause), name).toMatchObject({
              code: 'session-staged-coordinate-conflict',
            });
          }
          expect(journal.read(), name).toEqual(pending);
          expect(recovery.prepareSubscriptionCommands(), name).toEqual(pending);
        }
        const partition = yield* recovery.partition({
          coverage: [allocation],
          checkpoint,
        });

        expect(journal.read()).toEqual(pending);
        partition.commit();
        expect(journal.read()).toEqual([second]);
        expect(recovery.prepareSubscriptionCommands()).toMatchObject([
          { nodeIndex: 1 },
          { nodeIndex: null },
        ]);

        // 3 — A conflicting replacement cannot consume the original or suppress its sibling.
        journal.remove(second);
        journal.write({ ...second, payload: '{"changed":true}' });
        journal.write({ ...original, sessionId: 'sesn_z', sessionIndex: 3 });
        recovery.journalChanged(journal.key);
        yield* recovery.drain;
        yield* recovery.drain;
        expect(sent).toEqual([1, 2, 3]);
        expect(recovery.prepareSubscriptionCommands()[1]).toEqual(second);

        expect(journal.read()).toMatchObject([
          { payload: '{"changed":true}' },
          { sessionId: 'sesn_z' },
        ]);
      }),
  );

  const read = {
    claims,
    nodeId: 'node_original',
    offset: 0,
    storageGeneration: 0,
  };
  const tab = {
    request: aggregateRequest,
    userId: aggregateRequest.localAccountId,
    aggregateId: claims.aggregateId,
    storageGeneration: 0,
    boundClaims: undefined,
    isCurrent: () => true,
  };
  const invalidJournal = { code: 'node-storage-upgrade-journal-invalid' };
  const mismatch = { code: 'node-authentication-identity-mismatch' };
  const otherClaims = { ...claims, identity: { userId: 'other' } };

  it.each([
    [
      'unverified user alias',
      { claims: { ...claims, userId: 'other' } },
      { code: 'session-identity-binding-invalid' },
      undefined,
    ],
    [
      'wrong Aggregate',
      { claims: { ...claims, aggregateId: 'other' } },
      { code: 'session-aggregate-selection-mismatch' },
      undefined,
    ],
    [
      'other bound claims',
      { claims: otherClaims },
      { code: 'session-claims-mismatch' },
      claims,
    ],
    ['empty producer', { nodeId: '' }, invalidJournal, undefined],
    ['first page skipped', { offset: 1 }, invalidJournal, undefined],
    ['negative offset', { offset: -1 }, invalidJournal, undefined],
    ['foreign field', { extra: 'private' }, invalidJournal, undefined],
  ] as const)(
    'refuses %s without selecting a journal',
    async (_name, input, error, boundClaims) => {
      const journal = makeAggregateTabJournal({ ...tab, boundClaims });
      using reader = journal.reader;
      const attempt = { ...read, ...input };
      await expect(reader.read(attempt)).rejects.toMatchObject(error);
      expect(() => journal.snapshot()).toThrow(
        expect.objectContaining(invalidJournal),
      );
    },
  );

  // 1. Capture once. 2. Reject changed reads. 3. Switch producer, then detach during another read.
  it('pins the captured journal to one selection and fences a retired producer', async () => {
    const { entries } = stubLocalStorage();
    const { identity } = await makeAggregateNodeDefinition(
      aggregateRequest,
      claims,
      claims.aggregateId,
    );
    const key = await sessionKey(identity);
    const prefix = `aggregate:${key}.0:node_original:sesn_writer:`;
    entries.set(prefix + '3', '{');
    entries.set(prefix + '2', JSON.stringify(original));
    entries.set(prefix + '1', JSON.stringify(original));
    entries.set(
      prefix.replace('.0:', '.1:') + '1',
      JSON.stringify({ ...original, payload: 'old' }),
    );
    let current = true;
    const journal = makeAggregateTabJournal({
      ...tab,
      isCurrent: () => current,
    });
    using reader = journal.reader;
    const capture = {
      sessionKey: key,
      storageGeneration: 0,
      nodeId: read.nodeId,
      commands: [original],
    };
    // 1 — Corrupting storage after capture must leave the captured page stable.
    await expect(reader.read(read)).resolves.toEqual({
      commands: [original],
      done: true,
    });
    entries.set(prefix + '1', '{');
    await expect(reader.read({ ...read, offset: 1 })).resolves.toEqual({
      commands: [],
      done: true,
    });
    // 2 — A rejected continuation cannot replace the capture.
    for (const [name, change] of [
      ['past end', { offset: 2 }],
      ['changed storage generation', { storageGeneration: 1 }],
      ['changed selection', { claims: otherClaims }],
      ['skipped successor page', { nodeId: 'node_successor', offset: 1 }],
    ] as const) {
      const result = reader.read({ ...read, ...change });
      await expect(result, name).rejects.toMatchObject(invalidJournal);
      expect(journal.snapshot(), name).toEqual(capture);
    }
    expect(() => journal.snapshot('other')).toThrow(
      expect.objectContaining(mismatch),
    );
    expect(() => journal.snapshot(key, 'other')).toThrow(
      expect.objectContaining({ code: 'node-epoch-changed' }),
    );
    // 3 — A new producer must begin at offset zero.
    await expect(
      reader.read({ ...read, nodeId: 'node_successor' }),
    ).resolves.toEqual({ commands: [], done: true });
    await expect(reader.read(read)).rejects.toMatchObject(invalidJournal);
    expect(journal.snapshot()).toEqual({
      ...capture,
      nodeId: 'node_successor',
      commands: [],
    });
    expect(entries.get(prefix + '3')).toBe('{');

    const delayed = reader.read({ ...read, nodeId: 'node_third' });
    current = false;
    await expect(delayed).rejects.toMatchObject({ code: 'node-tab-detached' });
    expect(() => journal.snapshot()).toThrow(
      expect.objectContaining({ code: 'node-tab-detached' }),
    );
  });

  const recoveryPage = {
    storageGeneration: 0,
    claims,
    nodeId: read.nodeId,
    original: AggregateNodeCommandSchema.members[0],
    assertCurrent: () => {},
    checkSelection: async () => {},
  };

  it.each([
    ['over 100 commands', Array.from({ length: 101 }, () => original), true],
    ['unfinished empty page', [], false],
    ['malformed payload', [original, { ...original, payload: 42 }], true],
  ] as const)(
    'refuses %s before journal dispatch',
    async (_name, commands, done) => {
      const receive = vi.fn();
      const journal = {
        read: vi.fn().mockResolvedValueOnce({ commands, done }),
      };
      const signal = new AbortController().signal;
      const result = recoverTabJournal({
        ...recoveryPage,
        journal,
        signal,
        receive,
      });
      await expect(result).rejects.toMatchObject(invalidJournal);
      expect(journal.read).toHaveBeenCalledExactlyOnceWith(read);
      expect(receive).not.toHaveBeenCalled();
    },
  );

  // 1. Pause selection after a full page. 2. Retire before dispatch.
  it('rechecks the attachment after awaiting selection for a full page', async () => {
    const commands = Array.from({ length: 100 }, () => original);
    const checking = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const receive = vi.fn();
    let current = true;
    // 1 — A page at the size limit must reach selection.
    const result = recoverTabJournal({
      ...recoveryPage,
      journal: { read: async () => ({ commands, done: false }) },
      signal: new AbortController().signal,
      assertCurrent() {
        if (!current) throw makeZerospinError('node-tab-detached');
      },
      checkSelection() {
        checking.resolve();
        return release.promise;
      },
      receive,
    });
    await checking.promise;
    // 2 — Completing selection cannot revive a detached tab.
    current = false;
    release.resolve();
    await expect(result).rejects.toMatchObject({ code: 'node-tab-detached' });
    expect(receive).not.toHaveBeenCalled();
  });

  const storage = {
    prefix: 'aggregate',
    identityKey: 'identity',
    nodeId: read.nodeId,
    decode,
  };
  it('never writes or recovers an allocated journal command', () => {
    const { entries } = stubLocalStorage();
    const journal = makeStagedCommandJournal(storage);
    const allocated = {
      ...original,
      nodeId: read.nodeId,
      nodeIndex: 1,
      pushIndex: 1,
    };
    const key = journal.key + 'sesn_writer:1';
    journal.write(allocated);
    expect(entries.size).toBe(0);
    const saved = JSON.stringify(allocated);
    entries.set(key, saved);
    expect(journal.read()).toEqual([]);
    expect(entries.get(key)).toBe(saved);
  });

  it('deletes only the exact original, preserving the snapshot and any replacement', () => {
    const { entries, removeItem } = stubLocalStorage();
    const journal = makeStagedCommandJournal(storage);
    for (const sessionIndex of [3, 1, 2]) {
      journal.write({ ...original, sessionIndex });
    }
    journal.write({ ...original, payload: 'conflict' });
    entries.set('other-identity', 'unrelated');
    const snapshot = journal.read();
    expect(snapshot.map(command => command.sessionIndex)).toEqual([1, 2, 3]);
    expect(snapshot[0]).toEqual(original);
    journal.remove(original);
    expect(journal.read()).toEqual(snapshot.slice(1));
    removeItem.mockImplementationOnce(() => {
      throw new Error('Deletion denied');
    });
    journal.remove(snapshot[1]!);
    expect(journal.read()).toEqual(snapshot.slice(1));
    const changed = { ...snapshot[2]!, payload: 'conflict' };
    entries.set(journal.key + 'sesn_writer:3', JSON.stringify(changed));
    journal.remove(snapshot[2]!);
    expect(journal.read()).toEqual([snapshot[1], changed]);
    expect(entries.get('other-identity')).toBe('unrelated');
  });

  it.each([
    makeZerospinError('node-checkpoint-conflict'),
    makeZerospinError('node-producer-not-registered'),
    makeZerospinError('node-storage-reset-required'),
    makeZerospinError('node-synchronization-failed'),
    new Error('Unreadable retained SQLite'),
  ])('permits a single reset for %s', failure => {
    expect(shouldResetConnectedNode({ failure, attempted: false })).toBe(true);
    expect(shouldResetConnectedNode({ failure, attempted: true })).toBe(false);
  });

  it.each([
    'authentication-credentials-invalid',
    'aggregate-authentication-failed',
    'service-authentication-failed',
    'authorization-claims-invalid',
    'aggregate-authorization-failed',
    'service-authorization-failed',
    'node-authentication-identity-mismatch',
  ])('treats %s as a denial without resetting the producer', code => {
    const failure = makeZerospinError(code);
    expect(isNodeAdmissionRejected(failure)).toBe(true);
    expect(isNodeAdmissionRejected({ code })).toBe(false);
    expect(shouldResetConnectedNode({ failure, attempted: false })).toBe(false);
  });

  it.each([
    'node-authentication-rejected',
    'node-backend-timeout',
    'node-backend-unreachable',
    'node-storage-owner-busy',
    'node-storage-runtime-unavailable',
    'node-discovery-incomplete',
    'node-discovery-blocked',
    'node-subscription-closed',
    'node-projection-initialization-failed',
    'node-subscription-timeout',
    'node-storage-identity-mismatch',

    'node-credentials-timeout',
    'node-signed-out',
    'node-definition-session-mismatch',
    'session-aggregate-selection-mismatch',
    ...nodeStorageUpgradeFailureCodes,
    'node-read-tables-snapshot-required',
    'node-development-history-mismatch',
    'node-development-system-starting',
    'node-tab-detached',
    'node-closed',
    'node-offline',
    'node-local-preparation-timeout',
    'node-admission-uncertain',
    'node-admission-backlog-full',
    'node-push-blocked',
    'node-synchronization-blocked',
    'session-access-revoked',
    'session-access-unavailable',
    'actor-initializing',
    'rpc-invocation-failed',
    'session-claims-mismatch',
  ])('preserves the producer on %s', code => {
    expect(
      shouldResetConnectedNode({
        failure: makeZerospinError(code),
        attempted: false,
      }),
    ).toBe(false);
  });

  it.each([
    'aggregate-admission-backlog-full',
    'service-admission-backlog-full',
  ])('keeps %s retryable without rejecting authority', code => {
    const failure = makeZerospinError({ code, extra: { retryable: true } });
    expect(
      isNodeAdmissionBackpressure(Effect.runSync(encodeError(failure))),
    ).toBe(true);
    expect(isNodeAdmissionRejected(failure)).toBe(false);
    expect(
      isNodeAdmissionBackpressure({ code, extra: { retryable: false } }),
    ).toBe(false);

    expect(shouldResetConnectedNode({ failure, attempted: false })).toBe(false);
  });

  const startup = 'node-development-system-starting';
  const starting = makeZerospinError({ code: startup, status: 503 });
  const wrongStatus = makeZerospinError({ code: startup, status: 500 });
  const generic = makeZerospinError({
    code: 'authentication-unavailable',
    status: 503,
  });
  const unreachable = makeZerospinError('node-backend-unreachable');
  const revoked = makeZerospinError('session-access-revoked');
  const history = { verifiedHistoryId: 'old-history' };
  it.each([
    ['local CLI startup', starting, {}],
    ['verified local restart', unreachable, history],
  ] as const)(
    'waits for %s before authenticating again',
    async (_name, error, options) => {
      const { signal } = new AbortController();
      const probe = vi.fn(async () => 'verified').mockRejectedValueOnce(error);
      const result = waitForDevelopmentSystem(local, signal, probe, options);
      await expect(result).resolves.toBe('verified');
      expect(probe).toHaveBeenCalledTimes(2);
    },
  );

  it.each([
    ['remote startup', remote, starting, {}],
    ['wrong status', local, wrongStatus, {}],
    ['unrelated 503', local, generic, {}],
    ['unverified restart', local, unreachable, {}],
    ['remote restart', remote, unreachable, history],
    ['expired deadline', local, starting, { timeoutMs: 5 }],
    [
      'revoked access',
      local,
      revoked,
      { ...history, retrySessionAccess: true },
    ],
  ] as const)('does not retry %s', async (_name, url, error, options) => {
    const { signal } = new AbortController();
    const probe = vi.fn(async () => {
      throw error;
    });
    const result = waitForDevelopmentSystem(url, signal, probe, options);
    await expect(result).rejects.toBe(error);
    expect(probe).toHaveBeenCalledTimes(1);
  });

  it('stops CLI probes when the tab detaches', async () => {
    const controller = new AbortController();
    const probe = vi.fn(async () => {
      queueMicrotask(() => controller.abort());
      throw starting;
    });
    await expect(
      waitForDevelopmentSystem(local, controller.signal, probe),
    ).rejects.toMatchObject({ code: 'node-tab-detached' });
    expect(probe).toHaveBeenCalledTimes(1);
  });

  it.effect(
    'attributes the ten-second backend deadline and removes private URL fields',
    () =>
      Effect.gen(function* () {
        const fiber = yield* nodeNetworkProgram(Effect.never, {
          endpoint:
            'https://user:secret@zerospin.test/rpc?token=secret#private',
          operation: 'getSnapshot',
        }).pipe(Effect.forkChild);
        yield* TestClock.adjust('9999 millis');
        expect(fiber.pollUnsafe()).toBeUndefined();
        yield* TestClock.adjust('1 millis');
        const exit = yield* Effect.exit(Fiber.join(fiber));
        const failure = Result.getOrThrow(Exit.findError(exit));
        expect(Schema.is(Schema.toType(NodeBackendTimeoutError))(failure)).toBe(
          true,
        );
        expect(failure.message).toBe(
          'Backend is not responding. Try again shortly.',
        );
        expect(failure.extra).toEqual({
          endpoint: 'https://zerospin.test/rpc',
          operation: 'getSnapshot',
          timeoutMs: 10_000,
        });
      }),
  );

  const ticketRequest = {
    endpoint: 'https://zerospin.test',
    operation: 'createWebSocketTicket' as const,
  };
  it.effect('classifies an unreachable transport', () =>
    Effect.gen(function* () {
      const exit = yield* nodeNetworkProgram(
        Effect.fail(
          makeZerospinError({
            code: 'rpc-invocation-failed',
            extra: { networkUnavailable: true },
          }),
        ),
        ticketRequest,
      ).pipe(Effect.exit);
      const unreachable = Result.getOrThrow(Exit.findError(exit));
      expect(
        Schema.is(Schema.toType(NodeBackendUnreachableError))(unreachable),
      ).toBe(true);
      expect(unreachable.extra).toEqual(ticketRequest);
    }),
  );
  it.effect.each([
    'authentication-credentials-invalid',
    'rpc-invalid-response',
    'rpc-invocation-failed',
  ])('preserves %s', code =>
    Effect.gen(function* () {
      const failure = makeZerospinError(code);
      const exit = yield* Effect.exit(
        nodeNetworkProgram(Effect.fail(failure), ticketRequest),
      );
      expect(exit).toStrictEqual(Exit.fail(failure));
    }),
  );
  it.effect('preserves application defects', () =>
    Effect.gen(function* () {
      const defect = new TypeError('Unexpected application failure');
      const exit = yield* Effect.exit(
        nodeNetworkProgram(Effect.die(defect), ticketRequest),
      );
      expect(Exit.isFailure(exit)).toBe(true);
      if (Exit.isFailure(exit)) {
        expect(Cause.hasDies(exit.cause)).toBe(true);
        expect(Cause.squash(exit.cause)).toBe(defect);
      }
    }),
  );

  const failure = NodeBackendTimeoutError.make({
    cause: 'private cause',
    extra: {
      endpoint: 'https://zerospin.test',
      operation: 'getSnapshot',
      timeoutMs: 10_000,
    },
  });

  it.effect(
    'restores typed timeout diagnostics without private error data',
    () =>
      Effect.gen(function* () {
        const publicFailure = publicRpcError(failure);
        expect('stack' in publicFailure).toBe(false);
        expect('cause' in publicFailure).toBe(false);
        expect('scope' in publicFailure).toBe(false);
        const exit = yield* Effect.try({
          try: () => restoreRpcError(publicFailure),
          catch: nodeRpcErrorFor(['node-backend-timeout']),
        }).pipe(Effect.exit);
        const restored = Result.getOrThrow(Exit.findError(exit));
        expect(
          Schema.is(Schema.toType(NodeBackendTimeoutError))(restored),
        ).toBe(true);
        const encoded = yield* encodeError(restored);
        const timeoutMs = matchZerospinErrorCode({
          failure: recognizeZerospinError(NodeFailureSchema, encoded),
          onMatch: {
            'node-backend-timeout': error => {
              expectTypeOf(error.extra.timeoutMs).toEqualTypeOf<number>();
              expectTypeOf(error.extra.operation).toEqualTypeOf<
                'getSnapshot' | 'createWebSocketTicket' | 'registerNode'
              >();
              return error.extra.timeoutMs;
            },
          },
          onUnknown: () => -1,
        });
        expect(timeoutMs).toBe(10_000);
      }),
  );
  it.effect('restores the storage lease timeout', () =>
    Effect.gen(function* () {
      const busy = NodeStorageOwnerBusyError.make({
        extra: { timeoutMs: 15_000 },
      });
      const exit = yield* Effect.try({
        try: () => restoreRpcError(publicRpcError(busy)),
        catch: nodeRpcErrorFor(['node-storage-owner-busy']),
      }).pipe(Effect.exit);
      const restoredBusy = Result.getOrThrow(Exit.findError(exit));
      expect(
        Schema.is(Schema.toType(NodeStorageOwnerBusyError))(restoredBusy),
      ).toBe(true);
      expect(restoredBusy.message).toBe(busy.message);
      expect(restoredBusy.extra).toEqual({ timeoutMs: 15_000 });
    }),
  );
  it('refuses a malformed lease timeout', () => {
    const malformedBusy = makeZerospinError({
      code: 'node-storage-owner-busy',
      extra: { timeoutMs: -1 },
    });
    expect(() =>
      nodeRpcErrorFor(['node-storage-owner-busy'])(malformedBusy),
    ).toThrow(malformedBusy);
  });

  it.each([{ scope: 'actor' }, { unexpected: true }])(
    'keeps an undeclared field %o outside typed RPC failures',
    async field => {
      const payload = { ...failure.toJson(), ...field };
      await expect(
        Promise.resolve().then(() => restoreRpcError(payload)),
      ).rejects.toBe(payload);
      await expect(
        Promise.resolve().then(() =>
          nodeRpcErrorFor(['node-backend-timeout'])(payload),
        ),
      ).rejects.toBe(payload);
    },
  );

  it.effect.each([
    {
      name: 'query',
      changed: { endpoint: 'https://zerospin.test?token=private' },
    },
    {
      name: 'credentials',
      changed: { endpoint: 'https://user:secret@zerospin.test' },
    },
    { name: 'fragment', changed: { endpoint: 'https://zerospin.test#secret' } },
    { name: 'file URL', changed: { endpoint: 'file:///private' } },
    { name: 'trailing slash', changed: { endpoint: 'https://zerospin.test/' } },
    { name: 'invalid URL', changed: { endpoint: 'invalid' } },
    { name: 'zero delay', changed: { timeoutMs: 0 } },
    { name: 'fractional delay', changed: { timeoutMs: 0.5 } },
    { name: 'unknown operation', changed: { operation: 'undeclared' } },
  ])('refuses malformed backend timeout with $name', ({ changed }) =>
    Effect.gen(function* () {
      const malformed = makeZerospinError({
        code: failure.code,
        extra: { ...failure.extra, ...changed },
      });
      expect(() =>
        nodeRpcErrorFor(['node-backend-timeout'])(malformed),
      ).toThrow(malformed);
      const unknown = recognizeZerospinError(
        NodeFailureSchema,
        yield* encodeError(malformed),
      );
      expect(
        matchZerospinErrorCode({
          failure: unknown,
          onMatch: { 'node-backend-timeout': () => 'recognized' },
          onUnknown: () => 'unknown',
        }),
      ).toBe('unknown');
    }),
  );
});

it('selects fresh storage only across a verified clean of the remembered System', () => {
  const first = { systemId: 'system', id: 'a', replaced: [] };
  const clean = { systemId: 'system', id: 'c', replaced: ['a', 'b'] };
  const legacy = selectDevelopmentStorage(undefined, first, true);
  expect(legacy).toEqual({ systemId: 'system', id: 'a', storageId: null });
  expect(selectDevelopmentStorage(legacy, first, true)).toEqual(legacy);
  const replacement = selectDevelopmentStorage(legacy, clean, true);
  expect(replacement?.storageId).toBe('c');
  expect(selectDevelopmentStorage(replacement, clean, true)).toEqual(
    replacement,
  );
  expect(selectDevelopmentStorage(replacement, undefined, false)).toEqual(
    replacement,
  );

  const mismatch = expect.objectContaining({
    code: 'node-development-history-mismatch',
  });
  expect(() => selectDevelopmentStorage(replacement, first, true)).toThrow(
    mismatch,
  );
  const foreign = { ...clean, systemId: 'other' };
  expect(() => selectDevelopmentStorage(legacy, foreign, true)).toThrow(
    mismatch,
  );
  expect(() => selectDevelopmentStorage(legacy, undefined, true)).toThrow(
    mismatch,
  );
});

// Real MessagePorts, controlled browser events. Browser module loading and
// storage are exercised separately by the Chromium checks.
const privateEmail = 'private-person@example.invalid';
const workerUrl = 'https://worker.example/entry.js?token=secret';
const diagnosticsOptions = {
  sharedWorkerUrl: workerUrl,
  sessionName: 'account',
};
class WorkerError extends Event {
  error = null;
  message = `Worker failed for ${privateEmail}`;
  filename =
    'https://name:secret@worker.example/module.js?token=secret#private';
  lineno = 12;
  colno = 3;
}

function captureDiagnostics() {
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  const info = vi.spyOn(console, 'info').mockImplementation(() => {});

  return {
    errors,
    info,
    read() {
      const encoded = errors.mock.calls[0]?.[1];
      if (typeof encoded !== 'string') {
        throw new Error('Expected an eagerly serialized diagnostic');
      }
      const record = JSON.parse(encoded);

      return { encoded, record };
    },
  };
}

function stubWorker(api?: RpcTarget) {
  const { port1, port2 } = new MessageChannel();
  const posted = Promise.withResolvers<string>();
  const constructed = Promise.withResolvers<Worker>();
  let server: ReturnType<typeof newMessagePortRpcSession> | undefined;
  port2.addEventListener(
    'message',
    event => {
      const { clientId } = event.data;
      posted.resolve(clientId);
      if (api) {
        port2.postMessage({ type: 'zerospin-client-accepted', clientId });
        server = newMessagePortRpcSession(port2, api, {
          onSendError: publicRpcError,
        });
      }
    },
    { once: true },
  );
  port2.start();
  class Worker extends EventTarget {
    port = port1;

    constructor() {
      super();
      constructed.resolve(this);
    }
  }
  vi.stubGlobal('SharedWorker', Worker);
  vi.stubGlobal('ErrorEvent', WorkerError);
  vi.stubGlobal('location', { href: workerUrl });
  vi.stubGlobal('navigator', {
    onLine: true,
    locks: {
      request: (
        name: string,
        options: { signal: AbortSignal },
        callback: () => unknown,
      ) =>
        name.startsWith('zerospin:worker-client:')
          ? Promise.resolve().then(callback)
          : new Promise<void>(resolve => {
              // The active owner holds this lock; its loss callback must wait.
              options.signal.addEventListener('abort', () => resolve(), {
                once: true,
              });
            }),
    },
  });

  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal(
    'document',
    Object.assign(new EventTarget(), {
      visibilityState: 'visible',
    }),
  );

  return {
    port: port2,
    clientId: posted.promise,
    constructed: constructed.promise,
    [Symbol.dispose]() {
      server?.[Symbol.dispose]();
      port1.close();
      port2.close();
    },
  };
}

const replica = {
  beginAttachment: () => {},
  pendingCommands: () => [],
  view: () => {},
  reset: async () => {},
  recoveryWarning: () => {},
  state: () => {},
  attachmentReady: () => {},
  connectionFailed: () => {},
};

function serviceConnection() {
  const controller = new AbortController();
  const protocolFailed = vi.fn((_error: unknown) => controller.abort());
  const getAdmission = vi.fn(async () => {
    throw new Error('Unexpected admission');
  });
  const connection = makeConnectedServiceConnection({
    sessionId: 'sesn_test',
    signal: controller.signal,
    sharedWorkerUrl: workerUrl,
    request: serviceRequest,
    userId: 'member',
    revision: 1,
    offline: false,
    getAdmission,
    onProtocolFailure: protocolFailed,
  });
  return { connection, protocolFailed, getAdmission };
}

describe('SharedWorker connection diagnostics', () => {
  it.effect('reports a lost Standalone worker once during bootstrap', () =>
    Effect.gen(function* () {
      const { errors } = captureDiagnostics();
      using worker = stubWorker();
      const connectionFailed = vi.fn();
      const onProtocolFailure = vi.fn();
      const connection = makeStandaloneAggregateConnection({
        sessionId: 'sesn_test',
        key: 'draft-disconnect',
        sharedWorkerUrl: workerUrl,
        attachment: {
          sessionName: 'draft',
          pattern: '/draft',
          path: '/draft',
          claims: {},
        },
        signal: new AbortController().signal,
        onProtocolFailure,
      });
      const opening = yield* connection
        .start({ ...replica, connectionFailed })
        .pipe(Effect.scoped, Effect.exit, Effect.forkChild);
      const active = yield* Effect.promise(() => worker.constructed);
      active.dispatchEvent(new WorkerError('error'));
      expect(Exit.isFailure(yield* Fiber.join(opening))).toBe(true);
      expect(connectionFailed).toHaveBeenCalledExactlyOnceWith({
        error: expect.objectContaining({
          code: 'standalone-worker-unavailable',
        }),
      });
      expect(onProtocolFailure).not.toHaveBeenCalled();
      expect(errors).toHaveBeenCalledTimes(1);
    }),
  );

  it.effect(
    'restores a reset notice and releases its subscription on the first failed Standalone attachment',
    () =>
      Effect.gen(function* () {
        const { errors, read } = captureDiagnostics();
        const warning = yield* encodeError(
          makeZerospinError('standalone-state-reset'),
        );
        const received = vi.fn();

        const recipients = new Set<
          (error: IZerospinErrorJson) => Promise<void>
        >();

        using api = new StandaloneSharedWorkerApi(
          async () => {
            expect(recipients.size).toBe(1);
            await Promise.all([...recipients].map(notify => notify(warning)));
            throw makeZerospinError('node-execution-checkpoint-invalid');
          },
          () => Effect.void,
          () => Effect.succeed({ status: 'empty' }),
          Promise.resolve(),
          notify => {
            recipients.add(notify);
            return () => {
              recipients.delete(notify);
            };
          },
        );

        using worker = stubWorker(api);
        const onProtocolFailure = vi.fn();
        const connectionFailed = vi.fn();
        const connection = makeStandaloneAggregateConnection({
          sessionId: 'sesn_test',
          key: 'draft-notice',
          sharedWorkerUrl: workerUrl,
          attachment: {
            sessionName: 'draft',
            pattern: '/draft',
            path: '/draft',
            claims: {},
          },
          signal: new AbortController().signal,
          onProtocolFailure,
        });
        const exit = yield* Effect.exit(
          connection.start({
            ...replica,
            recoveryWarning: received,
            connectionFailed,
          }),
        );
        expect(connectionFailed).not.toHaveBeenCalled();
        expect(onProtocolFailure).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({
            code: 'node-execution-checkpoint-invalid',
          }),
        );
        expect(Exit.isFailure(exit)).toBe(true);
        if (Exit.isFailure(exit)) {
          expect(Cause.hasDies(exit.cause)).toBe(false);
          expect(Cause.squash(exit.cause)).toMatchObject({
            code: 'node-execution-checkpoint-invalid',
          });
        }
        expect(recipients.size).toBe(0);
        expect(errors).toHaveBeenCalledTimes(1);
        expect(read().record.clientId).toBe(
          yield* Effect.promise(() => worker.clientId),
        );
        expect(received).toHaveBeenCalledExactlyOnceWith({
          error: expect.objectContaining({
            code: 'standalone-state-reset',
            message: warning.message,
          }),
        });
        expect(received.mock.calls[0]?.[0].error).toBeInstanceOf(Error);
      }),
  );

  it('snapshots a single bounded failure without exposing private URL fields or arbitrary error data', () => {
    const { errors, info, read } = captureDiagnostics();
    const diagnostics = makeWorkerConnectionDiagnostics({
      sharedWorkerUrl:
        'https://name:secret@worker.example/entry.js?token=secret#private',
      sessionName: 'account',
    });
    diagnostics.clientId = 'client_diagnostic';
    diagnostics.step('worker.construct');
    diagnostics.complete('worker.construct');
    diagnostics.step('client.bootstrap');
    const original = Object.assign(
      new Error(
        'Module failed at https://name:secret@worker.example/module.js?token=secret#private and HTTPS://name:secret@worker.example/upper.js?token=secret#private and /entry.js?signature=relative-secret#fragment',
      ),
      {
        credentials: { token: 'never-log-this' },
        claims: { userId: 'never-log-this' },
      },
    );
    original.stack = `${original.stack ?? ''}\n${'x'.repeat(20000)}`;
    diagnostics.fail({ reason: 'worker-error', error: original });
    diagnostics.fail({ reason: 'rpc-disconnected', error: original });
    expect(errors).toHaveBeenCalledTimes(1);
    expect(info).not.toHaveBeenCalled();

    const { encoded, record } = read();
    expect(record).toMatchObject({
      scope: 'page',
      clientId: 'client_diagnostic',
      sharedWorkerUrl: 'https://worker.example/entry.js',
      phase: 'client.bootstrap',
      lastCompletedPhase: 'worker.construct',
      reason: 'worker-error',
    });
    expect(record.elapsedMs).toBeGreaterThanOrEqual(0);
    expect(record.error).toContain('Error');
    expect(record.error).not.toContain('Module failed');
    expect(record.error.length).toBeLessThanOrEqual(8192);

    expect(encoded).not.toMatch(
      /secret|never-log-this|credentials|claims|signature=/u,
    );
  });

  it('retains the failed phase for inaccessible error details', () => {
    const { read } = captureDiagnostics();
    const unreadable = makeWorkerConnectionDiagnostics(diagnosticsOptions);
    unreadable.step('worker.construct');
    unreadable.fail({
      reason: 'constructor-failed',
      error: Object.defineProperty(
        new Error('Private error details'),
        'cause',
        {
          get() {
            throw new Error('Cause getter failed');
          },
        },
      ),
    });

    expect(read().record).toMatchObject({
      reason: 'constructor-failed',
      phase: 'worker.construct',
      error: '[Error details unavailable]',
    });
  });

  it('contains telemetry and console failures', () => {
    const { errors } = captureDiagnostics();
    expect(() => {
      errors.mockImplementation(() => {
        throw new Error('Console unavailable');
      });
      const contained = makeWorkerConnectionDiagnostics({
        sharedWorkerUrl: '/worker.js',
        sessionName: 'account',
        verbose: true,
        recordPhase: () => {
          throw new Error('Collector closed');
        },
      });
      contained.step('worker.construct');
      contained.complete('worker.construct');
      contained.fail({ reason: 'constructor-failed', error: new Error() });
    }).not.toThrow();
  });

  const decoded = Schema.decodeUnknownResult(Schema.Number, {
    reportInput: true,
  })(privateEmail);
  if (!Result.isFailure(decoded)) {
    throw new Error('Expected a private validation failure');
  }
  const schemaError = decoded.failure;

  const validation = 'SchemaError: Session data failed validation';
  const wrapped = new Error(`Cannot load ${privateEmail}`, {
    cause: schemaError,
  });
  wrapped.stack = `${privateEmail}\n${'x'.repeat(20000)}`;
  const formatted = `SchemaError: Cannot load ${privateEmail}`;
  const known = makeZerospinError({
    code: 'node-execution-checkpoint-invalid',
    message: privateEmail,
    cause: formatted,
  });
  const unknown = Object.assign(new Error(privateEmail), {
    code: privateEmail,
    name: privateEmail,
  });

  const busy = NodeStorageOwnerBusyError.make({ extra: { timeoutMs: 15000 } });
  it.each([
    ['schema', schemaError, validation, null],
    ['wrapped schema', wrapped, validation, null],
    ['failure', Cause.fail(schemaError), validation, null],
    ['defect', Cause.die(wrapped), validation, null],
    [
      'rendered cause',
      new Error(privateEmail, { cause: formatted }),
      'Unknown failure',
      null,
    ],
    ['untrusted code', unknown, 'Error', null],
    ['known error', known, known.code, known.code],
    ['typed error', busy, busy.code, busy.code],
  ] as const)('summarizes %s privately', (_name, error, summary, code) => {
    const { errors, read } = captureDiagnostics();
    const recordPhase = vi.fn();
    const diagnostics = makeWorkerConnectionDiagnostics({
      ...diagnosticsOptions,
      recordPhase,
    });
    diagnostics.step('replica.delivery');
    diagnostics.fail({
      reason: 'exception',
      error,
      event: { type: 'error', message: privateEmail },
    });
    expect(errors).toHaveBeenCalledTimes(1);
    const { encoded, record } = read();
    expect(encoded).not.toContain(privateEmail);
    expect(encoded).not.toContain('Cannot load');
    expect(encoded).not.toContain('secret');
    expect(encoded.length).toBeLessThanOrEqual(16384);
    expect(record.event).not.toHaveProperty('message');

    expect(record.error).toContain(summary);
    expect(recordPhase).toHaveBeenCalledExactlyOnceWith(
      'replica.delivery',
      expect.any(Number),
      'failure',
      code,
    );
    expect(schemaError.message).toContain(privateEmail);
    expect(wrapped.message).toContain(privateEmail);
    expect(wrapped.cause).toBe(schemaError);
    expect(known.message).toBe(privateEmail);
  });

  it('keeps changing error and event labels private', () => {
    const { read } = captureDiagnostics();
    let codeReads = 0;
    const changingCode = Object.defineProperty(
      new Error(privateEmail),
      'code',
      {
        get: () => (++codeReads <= 2 ? known.code : privateEmail),
      },
    );
    let typeReads = 0;
    const changingEvent = Object.defineProperty(new Event('error'), 'type', {
      get: () => (++typeReads <= 2 ? 'error' : privateEmail),
    });

    const recordPhase = vi.fn();
    const diagnostics = makeWorkerConnectionDiagnostics({
      ...diagnosticsOptions,
      recordPhase,
    });
    diagnostics.fail({
      reason: 'exception',
      error: changingCode,
      event: changingEvent,
    });
    const { encoded, record } = read();
    expect(record.event.type).toBe('error');
    expect(record.error).toBe(known.code);
    expect(encoded).not.toContain(privateEmail);
    expect(recordPhase).toHaveBeenCalledWith(
      'connection.start',
      expect.any(Number),
      'failure',
      known.code,
    );
  });

  // 1. Start the connection. 2. Fail after worker construction but before admission.
  it.effect.each([
    { reason: 'startup-timeout', details: { timeoutMs: 15000 } },
    {
      reason: 'worker-error',
      details: {
        event: {
          type: 'error',
          filename: 'https://worker.example/module.js',
          lineno: 12,
          colno: 3,
        },
      },
    },
    { reason: 'message-error', details: { event: { type: 'messageerror' } } },
  ] as const)(
    'reports $reason during Service bootstrap',
    ({ reason, details }) =>
      Effect.gen(function* () {
        const { errors, info, read } = captureDiagnostics();
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        using worker = stubWorker();
        const { connection, getAdmission } = serviceConnection();
        // 1 — Wait for an actual worker before failing the handshake.
        const fiber = yield* connection
          .start(replica)
          .pipe(Effect.scoped, Effect.exit, Effect.forkChild);

        const active = yield* Effect.promise(() => worker.constructed);
        // 2 — No failing handshake may read credentials.
        if (reason === 'startup-timeout') {
          yield* Effect.promise(() => vi.advanceTimersByTimeAsync(15000));
        } else if (reason === 'worker-error') {
          active.dispatchEvent(new WorkerError('error'));
        } else if (reason === 'message-error') {
          active.port.dispatchEvent(new Event('messageerror'));
        }
        const result = yield* Fiber.join(fiber);
        expect(Exit.isFailure(result)).toBe(true);
        expect(errors).toHaveBeenCalledTimes(1);
        expect(info).not.toHaveBeenCalled();

        const { encoded, record } = read();
        expect(record).toMatchObject({
          ...details,
          reason,
          phase: 'client.bootstrap',
          lastCompletedPhase: 'worker.construct',
          clientId: expect.any(String),
        });
        expect(getAdmission).not.toHaveBeenCalled();
        expect(encoded).not.toMatch(/secret|never-log-this|private-person/u);
        if (record.event) expect(record.event).not.toHaveProperty('message');
      }),
  );

  it.effect(
    'reports terminal replica failure after attachment with the original error',
    () =>
      Effect.gen(function* () {
        const { errors, info, read } = captureDiagnostics();
        const nodeDefinition = yield* Effect.promise(() =>
          makeServiceNodeDefinition(serviceRequest, {
            identity: { userId: 'member' },
            identityBindings: {},
          }),
        );
        const snapshot: IServiceNodeSnapshot = {
          identity: nodeDefinition.identity,
          metadata: {
            nodeId: 'node_diagnostic',
            sessionKey: yield* Effect.promise(() =>
              sessionKey(nodeDefinition.identity),
            ),
            admittedThroughPushIndex: 0,
            serviceIndex: 0,
            dispositionChainHash: hash,
            pushPaused: false,
          },
          state: {
            localAvailability: 'available',
            authentication: 'verified',
            synchronization: 'online',
            blockedWork: false,
            admissionRejection: null,
            failure: null,
          },
          nodeIndex: 0,
          pushIndex: 0,
          outcomeIndex: 0,
          resources: [],
          commandCoverage: [],
        };
        class NodeApi extends RpcTarget {
          async subscribe(_input: unknown, sink: RpcStub<IServiceBrowserSink>) {
            await sink.view({
              ...snapshot,
              _tag: 'Snapshot',
              generation: 0,
            });
          }
        }
        class OwnerApi extends RpcTarget {
          ready() {
            return { version: sharedWorkerVersion, artifactUrl: workerUrl };
          }

          async attach(
            _attachment: unknown,
            _admission: unknown,
            _recovery: unknown,
            journal: RpcStub<IServiceTabJournal>,
          ) {
            await journal.read({
              storageGeneration: 0,
              claims: snapshot.identity.claims,
              nodeId: snapshot.metadata.nodeId,
              offset: 0,
            });
            return new RpcStub(new NodeApi());
          }
        }

        using worker = stubWorker(new OwnerApi());
        const { connection, protocolFailed } = serviceConnection();
        const original = makeZerospinError('node-execution-checkpoint-invalid');
        const result = yield* Effect.exit(
          connection.start({
            ...replica,
            view: () => {
              throw original;
            },
          }),
        );
        expect(Exit.isFailure(result)).toBe(true);
        expect(errors).toHaveBeenCalledTimes(1);
        expect(info).not.toHaveBeenCalled();
        const { record, encoded } = read();
        expect(record).toMatchObject({
          reason: 'exception',
          phase: 'replica.delivery',
          lastCompletedPhase: 'node.attachment',
          clientId: yield* Effect.promise(() => worker.clientId),
        });
        expect(protocolFailed).toHaveBeenCalledExactlyOnceWith(original);
        expect(record.error).toContain(original.code);
        expect(encoded).not.toMatch(/secret|never-log-this|private-person/u);
      }),
  );

  const portOptions = {
    sharedWorkerUrl: '/worker.js',
    name: 'account',
    onError: () => {},
  };
  // 1. Cancel a pending handshake. 2. Accept only the second client.
  it('keeps cancellation quiet and assigns a fresh client ID on retry with opt-in phase logging', async () => {
    const { errors, info } = captureDiagnostics();
    const controller = new AbortController();
    using first = stubWorker();
    const cancelled = acquireWorkerPort({
      ...portOptions,
      signal: controller.signal,
    });
    // 1 — Cancel after the first client has identified itself.
    const previous = await first.clientId;
    controller.abort();
    await expect(cancelled).rejects.toMatchObject({
      code: 'node-tab-detached',
    });
    expect(errors).not.toHaveBeenCalled();
    expect(info).not.toHaveBeenCalled();
    // 2 — Enable phase logging for the replacement.
    using second = stubWorker();
    const diagnostics = makeWorkerConnectionDiagnostics({
      ...diagnosticsOptions,
      verbose: true,
    });
    const retry = acquireWorkerPort({
      ...portOptions,
      signal: new AbortController().signal,
      diagnostics,
    });
    const clientId = await second.clientId;
    expect(clientId).not.toBe(previous);
    second.port.postMessage({ type: 'zerospin-client-accepted', clientId });
    (await retry).close();
    expect(errors).not.toHaveBeenCalled();
    expect(info).toHaveBeenCalled();
    expect(diagnostics.clientId).toBe(clientId);
  });

  it.each([
    [
      'invalid-client-reply',
      { credentials: 'never-log-this' },
      'node-connection-unavailable',
    ],
    [
      'client-reply-mismatch',
      { clientId: crypto.randomUUID() },
      'node-connection-unavailable',
    ],
    [
      'client-rejected',
      { type: 'zerospin-client-rejected' },
      'node-connection-release-failed',
    ],
  ] as const)('refuses %s before RPC', async (reason, changed, code) => {
    const { errors, read } = captureDiagnostics();
    using worker = stubWorker();
    const result = acquireWorkerPort({
      ...portOptions,
      signal: new AbortController().signal,
    });
    worker.port.postMessage({
      type: 'zerospin-client-accepted',
      clientId: await worker.clientId,
      ...changed,
    });
    await expect(result).rejects.toMatchObject({ code });
    expect(errors).toHaveBeenCalledTimes(1);
    const { encoded, record } = read();
    expect(record).toMatchObject({
      reason,
      phase: 'client.bootstrap',
      lastCompletedPhase: 'worker.construct',
    });
    expect(encoded).not.toContain('never-log-this');
  });

  it('rejects bootstrap privately and preserves the original worker construction error', async () => {
    const { errors, read } = captureDiagnostics();
    const events = new EventTarget();
    vi.stubGlobal('addEventListener', events.addEventListener.bind(events));
    vi.stubGlobal(
      'removeEventListener',
      events.removeEventListener.bind(events),
    );
    vi.stubGlobal('location', {
      href: 'https://worker.example/worker.js?token=secret',
    });
    vi.stubGlobal('navigator', {
      locks: { request: () => new Promise(() => {}) },
    });
    const channel = new MessageChannel();
    const original = {
      code: 'fixture-owner-failed',
      message: 'Owner construction failed',
      credentials: 'never-log-this',
    };
    const connections = makeWorkerConnections(() => {
      // oxlint-disable-next-line no-throw-literal -- Exercise a non-Error bootstrap defect while preserving its identity.
      throw original;
    });
    try {
      const received = Promise.withResolvers<unknown>();
      channel.port2.addEventListener(
        'message',
        event => received.resolve(event.data),
        { once: true },
      );
      channel.port2.start();
      events.dispatchEvent(
        new MessageEvent('connect', { ports: [channel.port1] }),
      );
      const clientId = crypto.randomUUID();
      channel.port2.postMessage({ type: 'zerospin-client', clientId });
      expect(await received.promise).toEqual({
        type: 'zerospin-client-rejected',
        clientId,
      });
      expect(errors).toHaveBeenCalledTimes(1);

      const { encoded, record } = read();
      expect(record).toMatchObject({
        scope: 'worker',
        clientId,
        reason: 'owner-construction-failed',
      });
      expect(record.error).not.toContain(original.message);
      expect(record.error).not.toContain(original.code);
      expect(encoded).not.toContain('secret');
      expect(encoded).not.toContain('never-log-this');

      await expect(connections.close()).rejects.toBe(original);
    } finally {
      await connections.close().catch(() => {});
      channel.port1.close();
      channel.port2.close();
    }
  });
});
