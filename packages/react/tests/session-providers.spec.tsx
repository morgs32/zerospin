import { act, Component, StrictMode, useState, type ReactNode } from 'react';
// @vitest-environment jsdom

import { it } from '@effect/vitest';
import { defineAggregate } from '@zerospin/core/aggregate/defineAggregate';
import { makeAggregateRelease } from '@zerospin/core/aggregate/make/makeAggregateRelease';
import { aggregateSessionRepoDbConfig } from '@zerospin/core/aggregateSession/aggregateSessionRepoDbConfig';
import { installAggregateNodeView } from '@zerospin/core/aggregateSession/installAggregateNodeView';
import { makeAggregateSession } from '@zerospin/core/aggregateSession/make/makeAggregateSession';
import { makeInitializedAggregateSession } from '@zerospin/core/aggregateSession/makeInitializedAggregateSession';
import { stageAggregateSessionCommandTx } from '@zerospin/core/aggregateSession/stageCommand/stageAggregateSessionCommandTx/stageAggregateSessionCommandTx';
import type { IAggregateSessionDefinition } from '@zerospin/core/aggregateSession/types';
import { applyOperationTx } from '@zerospin/core/contracts/applyOperationTx';
import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeAggregateContractRelease } from '@zerospin/core/contracts/make/makeAggregateContractRelease';
import type { IAnyOperation } from '@zerospin/core/contracts/types';
import { makeResourceDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { makeSqliteDrizzle } from '@zerospin/core/drizzle/make/makeSqliteDrizzle';
import { makeTx, rehearse } from '@zerospin/core/drizzle/make/makeTx';
import { provisionDb } from '@zerospin/core/drizzle/provisionDb/provisionDb';
import { MonotonicFactory } from '@zerospin/core/services/MonotonicFactory';
import { PublishableKey } from '@zerospin/core/services/PublishableKey';
import { ZerospinApiUrl } from '@zerospin/core/services/ZerospinApiUrl';
import { makeAggregateSessionDefinition } from '@zerospin/core/sessionDefinition/makeAggregateSessionDefinition';
import type {
  ISessionFailureReport,
  ISessionLifecycleState,
} from '@zerospin/core/sessionFailure/types';
import type { ISystem } from '@zerospin/core/system/types';
import {
  ensureZerospinError,
  makeZerospinError,
  type IZerospinError,
} from '@zerospin/error';
import { makeTelemetryCollector, TelemetryCollector } from '@zerospin/logger';
import {
  ConnectedUserProvider,
  SessionProvider,
  SessionReady,
  useAggregateCommandOutcome,
  useConnectedAggregateSession,
  useConnectedUser,
  useLiveQuery,
  useMockAggregateSession,
  useSession,
  useSessionState,
} from '@zerospin/react';
import {
  defineModel,
  makeModelVersion,
  primitives,
  RowNotFound,
} from '@zerospin/sdk/browser';
import { CuidFactory } from '@zerospin/shapes';
import { eq } from 'drizzle-orm';
import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Redacted from 'effect/Redacted';
import * as Schema from 'effect/Schema';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, vi } from 'vitest';
import { createStore } from 'zustand/vanilla';

import { openTestDb } from '../../../tests/support/openTestDb.ts';

const constructors = vi.hoisted(() => ({
  connected: vi.fn(),
  mock: vi.fn(),
}));

vi.mock('@zerospin/browser/makeConnectedAggregateSession', () => ({
  makeConnectedAggregateSession: constructors.connected,
}));
vi.mock('@zerospin/browser/makeMockAggregateSession', () => ({
  makeMockAggregateSession: constructors.mock,
}));

const accountDefinition = makeAggregateSessionDefinition<ISystem>()({
  systemName: 'react-lifetime',
  sessionName: 'account',
  aggregateName: 'account',
  aggregateVersion: 1,
  actorName: 'user',
  actorVersion: 1,
  claimsSchema: Schema.Struct({ aggregateId: Schema.String }),
  models: {},
  contracts: {},
});
const guestDefinition = makeAggregateSessionDefinition<ISystem>()({
  systemName: 'react-lifetime',
  sessionName: 'guest',
  aggregateName: 'guest',
  aggregateVersion: 1,
  actorName: 'user',
  actorVersion: 1,
  claimsSchema: Schema.Struct({ aggregateId: Schema.String }),
  models: {},
  contracts: {},
});
const selection = vi.hoisted(() => {
  let saved: { userId: string | null; revision: number } = {
    userId: null,
    revision: 0,
  };
  const listeners = new Set<() => void>();
  const select = async (userId: string | null) => {
    if (saved.userId !== userId) {
      saved = { userId, revision: saved.revision + 1 };
      for (const listener of listeners) listener();
    }
    return saved;
  };
  return { read: vi.fn(async () => saved), select, listeners };
});
vi.mock('@zerospin/browser/connectedUser', () => ({
  readConnectedUser: selection.read,
  selectConnectedUser: selection.select,
  clearConnectedUser: () => selection.select(null),
  subscribeConnectedUser(listener: () => void) {
    selection.listeners.add(listener);
    return () => selection.listeners.delete(listener);
  },
}));
const applicationLayer = Layer.mergeAll(
  Layer.succeed(PublishableKey, Redacted.make('pk_test')),
  Layer.succeed(ZerospinApiUrl, 'https://react-lifetime.invalid'),
);

interface IFakeInputs {
  definition: IAggregateSessionDefinition;
  connectedUser?: {
    getCredentials?: () => Effect.Effect<unknown, IZerospinError>;
  };
}
type IFakeState = ISessionLifecycleState & { initialized: object | null };

/** Only browser acquisition is substituted; the React hooks and providers are real. */
function makeFakeSession(inputs: IFakeInputs) {
  const startup = Promise.withResolvers<void>();
  const store = createStore<IFakeState>(() => ({
    status: 'idle',
    failure: null,
    initialized: null,
  }));
  const reportFailure = vi.fn((report: ISessionFailureReport) => {
    const error = ensureZerospinError({
      code: 'session-failed',
      message: 'Session failed.',
      error: report.error,
    });
    store.setState({
      ...(report.origin === 'session'
        ? { status: 'failed', initialized: null }
        : {}),
      failure: error,
    });
  });
  return {
    sessionDefinition: inputs.definition,
    systemName: inputs.definition.systemName,
    claimsSchema: inputs.definition.claimsSchema,
    store,
    reportFailure,
    initialize: vi.fn(() => {
      store.setState({ status: 'initializing' });
      if (startupNotice) {
        reportFailure({ origin: 'recovery', error: startupNotice });
      }
      return startup.promise;
    }),
    dispose: vi.fn(async () => {
      store.setState({ status: 'disposed', initialized: null });
    }),
    ready() {
      store.setState({ status: 'ready', initialized: {} });
      startup.resolve();
    },
    failStartup: startup.reject,
    readCredentials: inputs.connectedUser?.getCredentials,
  };
}
type IFakeSession = ReturnType<typeof makeFakeSession>;

let sessions: IFakeSession[];
let container: HTMLDivElement;
let root: Root;
let readSession: object | null;
let startupNotice: IZerospinError | undefined;

function latestSession() {
  const session = sessions.at(-1);
  if (!session) throw new Error('No session has been constructed.');
  return session;
}

function Reader() {
  readSession = useSession(accountDefinition);
  return <p>Account ready</p>;
}

function AccountState() {
  const { isEnabled, isReady } = useSessionState(accountDefinition);
  return (
    <output>{!isEnabled ? 'inactive' : isReady ? 'ready' : 'opening'}</output>
  );
}

function PublicShell() {
  const [count, setCount] = useState(0);
  return (
    <button id="public-counter" onClick={() => setCount(count + 1)}>
      {count}
    </button>
  );
}

class UiBoundary extends Component<{
  children: ReactNode;
  onCatch?(error: unknown): void;
}> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override componentDidCatch(error: unknown) {
    this.props.onCatch?.(error);
  }

  override render() {
    return this.state.failed ? <p>App fallback</p> : this.props.children;
  }
}

function AccountApp({
  accountId,
  token = 'first',
  onFailure,
}: {
  accountId: string | null;
  token?: string;
  onFailure?: (error: unknown) => void;
}) {
  const auth = {
    userId: accountId ?? 'a',
    getCredentials: () => Effect.succeed({ token }),
  };
  return (
    <>
      <PublicShell />
      <ConnectedUserProvider auth={auth}>
        <AccountSession
          accountId={accountId}
          {...(onFailure ? { onFailure } : {})}
        />
      </ConnectedUserProvider>
    </>
  );
}

function AccountSession({
  accountId,
  onFailure,
}: {
  accountId: string | null;
  onFailure?: (error: unknown) => void;
}) {
  const account = useConnectedAggregateSession(
    accountDefinition,
    () =>
      accountId
        ? {
            sharedWorkerUrl: '/account.worker.js',
            layer: applicationLayer,
            aggregateId: accountId,
          }
        : null,
    onFailure ? { onFailure } : undefined,
  );
  return (
    <SessionProvider session={account}>
      <AccountState />
      <SessionReady
        definition={accountDefinition}
        fallback={<p>Opening account</p>}
      >
        <Reader />
      </SessionReady>
    </SessionProvider>
  );
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  sessions = [];
  readSession = null;
  startupNotice = undefined;
  constructors.connected.mockImplementation((inputs: IFakeInputs) => {
    const session = makeFakeSession(inputs);
    sessions.push(session);
    return session;
  });
  constructors.mock.mockImplementation((inputs: IFakeInputs) => {
    const session = makeFakeSession(inputs);
    sessions.push(session);
    return session;
  });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container, { onCaughtError: () => {} });
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.clearAllMocks();
});

it('observes only the authoritative result of the exact staged command', async () => {
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const opened = yield* openTestDb({});
        const config = makeResourceDbConfig({
          models: {},
          otherTables: aggregateSessionRepoDbConfig.tables,
        });
        const db = makeSqliteDrizzle(opened.db.$client, config);
        yield* provisionDb({ db, definition: config.definition });
        const sessionId = 'sesn_outcome' as const;
        db.insert(config.schema.sessionMetadata)
          .values({
            sessionId,
            lastSessionIndex: 1,
            afterNodeIndex: 0,
            aggregateIndex: 0,
            dispositionChainHash: '0'.repeat(64),
          })
          .run();
        const initialized = yield* makeInitializedAggregateSession({
          sessionDefinition: accountDefinition,
          db,
          admitted: {
            sessionId,
            aggregateId: 'acc_outcome',
            actorName: 'user',
            actorVersion: 1,
            claims: { aggregateId: 'acc_outcome' },
          },
        });
        const context = Context.make(CuidFactory, () =>
          Effect.succeed('outcome'),
        ).pipe(
          Context.add(MonotonicFactory, () => Effect.succeed('mono')),
          Context.add(TelemetryCollector, makeTelemetryCollector()),
        );
        const session = makeAggregateSession({
          sessionDefinition: accountDefinition,
          execution: {
            runSync: Effect.runSyncWith(context),
            runPromise: Effect.runPromiseWith(context),
          },
          onTerminalFailure: () => {},
        });
        session.store.setState({ status: 'ready', initialized });
        function Outcome(props: { sessionId: string }) {
          const value = useAggregateCommandOutcome({
            session,
            submission: { sessionId: props.sessionId, sessionIndex: 1 },
          });
          return (
            <output>
              {value.status === 'failed'
                ? `${value.status}:${value.failure.code}`
                : value.status}
            </output>
          );
        }
        yield* Effect.promise(() =>
          act(async () => root.render(<Outcome sessionId={sessionId} />)),
        );
        expect(container.textContent).toBe('unknown');
        yield* Effect.promise(() =>
          act(async () => {
            db.insert(config.schema.commands)
              .values({
                sessionIndex: 1,
                commandName: 'send',
                payload: '{}',
                stagingOutcome: '{}',
                nodeId: null,
                nodeIndex: null,
                pushIndex: null,
                inverseOperations: null,
                aggregateIndex: null,
                failure: null,
              })
              .run();
          }),
        );
        expect(container.textContent).toBe('pending');
        yield* Effect.promise(() =>
          act(async () => {
            db.update(config.schema.commands)
              .set({
                aggregateIndex: 1,
                failure: JSON.stringify({
                  _tag: 'ZerospinError',
                  code: 'send-failed',
                  message: 'Failed',
                  status: null,
                  extra: null,
                }),
              })
              .where(eq(config.schema.commands.sessionIndex, 1))
              .run();
          }),
        );
        expect(container.textContent).toBe('failed:send-failed');
        yield* Effect.promise(() =>
          act(async () => root.render(<Outcome sessionId="sesn_other" />)),
        );
        expect(container.textContent).toBe('unknown');
        yield* Effect.promise(() => act(async () => root.unmount()));
      }),
    ),
  );
});

it.effect(
  'reruns only for committed changes entering, leaving or matching the current predicate',
  () =>
    Effect.gen(function* () {
      const member = makeModelVersion(
        defineModel({ name: 'member', abbreviation: 'mem' }),
        {
          version: 1,
          attributes: {
            userId: primitives.text(),
            role: primitives.text({ nullable: true }),
          },
          indexes: [],
        },
      );
      const models = { member };
      const read = vi.fn();

      const { db, config } = yield* openTestDb(models);
      const session = {
        models,
        store: createStore(() => ({
          status: 'ready' as const,
          failure: null,
          initialized: { db },
        })),
      };
      function Member({ userId }: { userId: string }) {
        const { data } = useLiveQuery({
          session,
          key: userId,
          query: (db, key) =>
            Effect.gen(function* () {
              read(key);
              db.findMany(member); // Constructing a read alone tracks nothing.
              const where = {
                userId: { eq: key },
                NOT: { role: { OR: ['reader', 'guest'] } },
              };
              const row = yield* db.findFirst(member, { where });
              return row?.role ?? 'missing';
            }),
        });
        return <p>{data}</p>;
      }
      const write = makeTx('changeMember')(function* (
        tx,
        operation: IAnyOperation,
      ) {
        yield* applyOperationTx({ tx, operation, appliedAt: new Date(0) });
      });
      const row = {
        model: member,
        modelVersion: 1,
        resourceId: 'mem_one',
      } as const;
      const carol = {
        ...row,
        operationName: 'create',
        body: { attributes: { userId: 'Carol', role: 'admin' } },
      } as const;
      const remove = { ...row, operationName: 'delete', body: {} } as const;
      const commit = (operation: IAnyOperation) =>
        Effect.promise(() =>
          act(async () => {
            Effect.runSync(write(db, operation));
          }),
        );
      const updateBob = (role: string | null) =>
        commit({
          ...row,
          operationName: 'update',
          body: { attributes: { userId: 'Bob', role } },
        });

      yield* Effect.promise(() =>
        act(async () => root.render(<Member userId="Bob" />)),
      );
      read.mockClear();
      yield* rehearse(db, tx =>
        applyOperationTx({
          tx,
          appliedAt: new Date(0),
          operation: {
            ...carol,
            body: { attributes: { userId: 'Bob', role: 'admin' } },
          },
        }),
      );
      yield* commit(carol);
      yield* updateBob(null); // SQL NOT preserves the unknown comparison.
      yield* updateBob('reader');
      expect(read).not.toHaveBeenCalled();
      yield* updateBob('admin');
      expect(read).toHaveBeenCalledTimes(1);
      expect(container.textContent).toBe('admin');
      yield* updateBob('reader');
      expect(read).toHaveBeenCalledTimes(2);
      expect(container.textContent).toBe('missing');

      // Row detail for Carol must not hide a raw update to Bob in the same commit.
      const secondCarol = { ...carol, resourceId: 'mem_two' } as const;
      const bob = eq(config.schema.member.id, row.resourceId);
      const mixed = makeTx('changeMembers')(function* (tx) {
        yield* applyOperationTx({
          tx,
          operation: secondCarol,
          appliedAt: new Date(0),
        });
        tx.update(config.schema.member)
          .set({ role: 'writer' })
          .where(bob)
          .run();
      });
      yield* Effect.promise(() =>
        act(async () => {
          Effect.runSync(mixed(db));
        }),
      );
      expect(read).toHaveBeenCalledTimes(3);
      expect(container.textContent).toBe('writer');

      // A listener's raw and tracked commits share the next notification.
      const stop = db.$client.subscribeToTableChanges(() => {
        stop();
        db.update(config.schema.member)
          .set({ role: 'reader' })
          .where(bob)
          .run();
        Effect.runSync(
          write(db, { ...remove, resourceId: secondCarol.resourceId }),
        );
      });
      yield* commit({
        ...secondCarol,
        operationName: 'update',
        body: { attributes: { role: 'reader' } },
      });
      expect(read).toHaveBeenCalledTimes(4);
      expect(container.textContent).toBe('missing');

      yield* Effect.promise(() =>
        act(async () => root.render(<Member userId="Carol" />)),
      );
      read.mockClear();
      yield* updateBob('writer');
      yield* commit(remove);
      expect(read).not.toHaveBeenCalled();
      yield* commit(carol);
      expect(read).toHaveBeenCalledTimes(1);
      yield* commit(remove);
      expect(read).toHaveBeenCalledTimes(2);
      expect(container.textContent).toBe('missing');
    }),
);

/*
 * 1. Watch a room with a pending close command.
 * 2. Deliver another room and replay close without rerunning the query.
 * 3. Resolve close with a failure and observe the room reopen once.
 */
it.effect(
  'renders only a matching net change after Session undo, Node delivery and replay',
  () =>
    Effect.gen(function* () {
      // 1 — The optimistic edit is already visible when the query mounts.
      const room = makeModelVersion(
        defineModel({ name: 'room', abbreviation: 'rm' }),
        {
          version: 1,
          attributes: { state: primitives.text() },
          indexes: [],
        },
      );
      const models = { room };
      const close = makeAggregateContractRelease(
        defineAggregateContract('close'),
        {
          version: 1,
          payload: {},
          operations: { update: room.operations.update },
          program: Effect.fn('close.program')(function* (props) {
            const { operations } = props;
            yield* operations.update({
              resourceId: 'rm_one',
              attributes: { state: 'closed' },
            });
          }),
        },
      );
      const release = makeAggregateRelease(
        defineAggregate({ name: 'account' }),
        {
          version: 1,
          models,
          system: { close },
          actors: {},
        },
      );
      const definition = makeAggregateSessionDefinition<ISystem>()({
        ...accountDefinition,
        models: release.models,
        contracts: release.contracts,
      });
      const opened = yield* openTestDb(models);
      const config = makeResourceDbConfig({
        models,
        otherTables: aggregateSessionRepoDbConfig.tables,
      });
      const db = makeSqliteDrizzle(opened.db.$client, config);
      yield* provisionDb({ db, definition: config.definition });
      const replica = { db, definition, sessionId: 'sesn_room' } as const;
      const resource = {
        modelName: 'room',
        version: 1,
        id: 'rm_one',
        state: 'open',
        createdAt: new Date(0),
        updatedAt: new Date(0),
      };
      const initial = {
        _tag: 'Snapshot',
        generation: 0,
        nodeIndex: 0,
        pushIndex: 0,
        outcomeIndex: 0,
        identity: {
          apiUrl: 'https://rooms.example',
          publishableKey: 'pub_room',
          systemName: 'react-lifetime',
          aggregateName: 'account',
          aggregateVersion: 1,
          aggregateId: 'one',
          actorName: 'user',
          actorVersion: 1,
          sessionName: 'account',
          claims: { aggregateId: 'one' },
          definitionHash: 'room',
        },
        metadata: {
          nodeId: 'node_room',
          sessionKey: 'room',
          aggregateId: 'one',
          pushPaused: false,
          admittedThroughPushIndex: 0,
          aggregateIndex: 0,
          dispositionChainHash: '0'.repeat(64),
        },
        state: {
          localAvailability: 'available',
          authentication: 'remembered',
          synchronization: 'offline',
          blockedWork: false,
          admissionRejection: null,
          failure: null,
        },
        resources: [resource],
        commandCoverage: [],
      } as const;
      const installed = yield* installAggregateNodeView({
        ...replica,
        delivery: initial,
      });
      const initialized = yield* makeInitializedAggregateSession({
        db,
        sessionDefinition: definition,
        admitted: { ...initial.identity, sessionId: replica.sessionId },
      });
      yield* stageAggregateSessionCommandTx(db, {
        initialized,
        contractName: 'close',
        contract: close,
        payload: {},
      }).pipe(
        Effect.provideService(CuidFactory, () => Effect.succeed('close')),
      );
      const session = {
        models,
        store: createStore(() => ({
          status: 'ready' as const,
          failure: null,
          initialized,
        })),
      };
      const read = vi.fn();
      function Room() {
        const { data } = useLiveQuery({
          session,
          query: reader => {
            read();
            return reader.findFirstOrThrow(room, { where: { id: 'rm_one' } });
          },
        });
        return <p>{data.state}</p>;
      }
      yield* Effect.promise(() => act(async () => root.render(<Room />)));
      expect(container.textContent).toBe('closed');
      read.mockClear();
      // 2 — Only rm_two changes after replay.
      const delivery = {
        ...initial,
        _tag: 'Delta',
        afterNodeIndex: 0,
        nodeIndex: 1,
        metadata: {
          ...initial.metadata,
          aggregateIndex: 1,
          dispositionChainHash: '1'.repeat(64),
        },
        delta: { upserted: [{ ...resource, id: 'rm_two' }], deleted: [] },
      } as const;
      yield* Effect.promise(() =>
        act(async () => {
          const next = Effect.runSync(
            installAggregateNodeView({ ...replica, installed, delivery }),
          );
          if (next === 'gap') throw new Error('Expected a contiguous delta');
          expect(read).not.toHaveBeenCalled();
          // 3 — The rejection removes the prediction on rm_one.
          Effect.runSync(
            installAggregateNodeView({
              ...replica,
              installed: next,
              delivery: {
                ...delivery,
                afterNodeIndex: 1,
                nodeIndex: 3,
                pushIndex: 1,
                outcomeIndex: 1,
                metadata: {
                  ...delivery.metadata,
                  aggregateIndex: 2,
                  dispositionChainHash: '2'.repeat(64),
                },
                delta: { upserted: [], deleted: [] },
                commandCoverage: [
                  {
                    sessionId: replica.sessionId,
                    sessionIndex: 1,
                    commandName: 'close',
                    nodeId: 'node_room',
                    nodeIndex: 2,
                    pushIndex: 1,
                    resolution: {
                      id: 'cmd_close',
                      commandName: 'close',
                      aggregateIndex: 2,
                      failure: {
                        _tag: 'ZerospinError',
                        code: 'close-rejected',
                        message: 'Room stays open',
                        status: null,
                        extra: null,
                      },
                    },
                  },
                ],
              },
            }),
          );
        }),
      );
      expect(read).toHaveBeenCalledTimes(1);
      expect(container.textContent).toBe('open');
    }),
);

it('tracks the tables read for the current key and isolates a committed query failure', async () => {
  const room = makeModelVersion(
    defineModel({ name: 'room', abbreviation: 'rm' }),
    {
      version: 1,
      attributes: { state: primitives.text() },
      indexes: [],
    },
  );
  const message = makeModelVersion(
    defineModel({ name: 'message', abbreviation: 'msg' }),
    {
      version: 1,
      attributes: { text: primitives.text() },
      indexes: [],
    },
  );
  const models = { room, message };
  const roomId = 'rm_one' as const;
  const failure = new Error('Room unavailable');
  const caught = vi.fn();
  const read = vi.fn();

  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { db, config } = yield* openTestDb(models);
        const session = {
          sessionDefinition: { models },
          store: createStore(() => ({
            status: 'ready' as const,
            failure: null,
            initialized: { db },
          })),
        };
        const timestamps = { createdAt: new Date(), updatedAt: new Date() };
        db.insert(config.schema.room)
          .values(
            yield* room.table.encodeRow({
              ...timestamps,
              id: roomId,
              state: 'open',
            }),
          )
          .run();
        db.insert(config.schema.message)
          .values(
            yield* message.table.encodeRow({
              ...timestamps,
              id: 'msg_one',
              text: 'First',
            }),
          )
          .run();

        function Messages(props: { roomId: typeof roomId | null }) {
          const { data } = useLiveQuery({
            session,
            key: props.roomId,
            query: (db, id) =>
              Effect.gen(function* () {
                read(id);
                if (id === null) return 'Choose a room';
                const current = yield* db.findFirstOrThrow(room, {
                  where: { id },
                });
                if (current.state === 'closed') return 'Closed';
                if (current.state === 'unavailable') {
                  return yield* Effect.fail(failure);
                }
                return (yield* db.findMany(message))
                  .map(row => row.text)
                  .join(',');
              }),
          });
          return <p>{data}</p>;
        }
        function Sibling() {
          const { data } = useLiveQuery({
            session,
            query: db => db.findFirstOrThrow(message),
          });
          return <aside>{data.text}</aside>;
        }
        function App(props: { roomId: typeof roomId | null }) {
          return (
            <>
              <UiBoundary onCatch={caught}>
                <Messages roomId={props.roomId} />
              </UiBoundary>
              <Sibling />
            </>
          );
        }

        yield* Effect.promise(() =>
          act(async () => root.render(<App roomId={roomId} />)),
        );
        expect(container.querySelector('p')?.textContent).toBe('First');
        yield* Effect.promise(() =>
          act(async () => {
            db.update(config.schema.room).set({ state: 'closed' }).run();
          }),
        );
        expect(container.querySelector('p')?.textContent).toBe('Closed');
        read.mockClear();
        yield* Effect.promise(() =>
          act(async () => {
            db.update(config.schema.message).set({ text: 'Edited' }).run();
          }),
        );
        expect(read).not.toHaveBeenCalled();
        yield* Effect.promise(() =>
          act(async () => {
            db.update(config.schema.room).set({ state: 'open' }).run();
          }),
        );
        expect(container.querySelector('p')?.textContent).toBe('Edited');
        yield* Effect.promise(() =>
          act(async () => {
            db.update(config.schema.message).set({ text: 'Reopened' }).run();
          }),
        );
        expect(container.querySelector('p')?.textContent).toBe('Reopened');
        yield* Effect.promise(() =>
          act(async () => root.render(<App roomId={null} />)),
        );
        expect(container.querySelector('p')?.textContent).toBe('Choose a room');
        read.mockClear();
        yield* Effect.promise(() =>
          act(async () => {
            db.update(config.schema.message).set({ text: 'Later' }).run();
          }),
        );
        expect(read).not.toHaveBeenCalled();
        yield* Effect.promise(() =>
          act(async () => root.render(<App roomId={roomId} />)),
        );
        expect(container.querySelector('p')?.textContent).toBe('Later');
        yield* Effect.promise(() =>
          act(async () => {
            db.update(config.schema.room).set({ state: 'unavailable' }).run();
            db.update(config.schema.message).set({ text: 'Still live' }).run();
          }),
        );
        expect(caught).toHaveBeenCalledExactlyOnceWith(failure);
        expect(container.querySelector('aside')?.textContent).toBe(
          'Still live',
        );
        yield* Effect.promise(() => act(async () => root.unmount()));
      }),
    ),
  );
});

describe('managed React sessions', () => {
  it('settles denial until the account is reopened and ignores the old session', async () => {
    const caught = vi.fn();
    await act(async () =>
      root.render(
        <UiBoundary onCatch={caught}>
          <AccountApp accountId="a" />
        </UiBoundary>,
      ),
    );
    const old = latestSession();
    await act(async () => old.ready());
    const denied = makeZerospinError('session-access-revoked');
    await act(async () =>
      old.reportFailure({ origin: 'session', error: denied }),
    );
    expect(caught).toHaveBeenCalledWith(denied);
    expect(latestSession()).toBe(old);
    expect(container.textContent).not.toContain('Account ready');
    await act(async () => root.render(<AccountApp accountId={null} />));
    expect(old.dispose).toHaveBeenCalledOnce();
    await act(async () => root.render(<AccountApp accountId="a" />));
    const fresh = latestSession();
    expect(fresh).not.toBe(old);
    await act(async () => fresh.ready());
    await act(async () =>
      old.reportFailure({ origin: 'session', error: denied }),
    );
    expect(readSession).toBe(fresh);
  });

  it('gates a stale tab after a switch and exposes a cleared offline selection as null', async () => {
    function User() {
      const user = useConnectedUser();
      return <p>{user?.userId ?? 'Sign in online'}</p>;
    }
    const alice = {
      userId: 'alice',
      getCredentials: () => Effect.succeed({ token: 'alice' }),
    };
    await act(async () =>
      root.render(
        <ConnectedUserProvider auth={alice}>
          <User />
        </ConnectedUserProvider>,
      ),
    );
    expect(container.textContent).toBe('alice');
    await act(async () => {
      await selection.select('bob');
    });
    await act(async () =>
      root.render(
        <ConnectedUserProvider auth={{ ...alice }}>
          <User />
        </ConnectedUserProvider>,
      ),
    );
    expect(container.textContent).toBe('');
    const saved = await selection.read();
    const lookup = Promise.withResolvers<typeof saved>();
    selection.read.mockReturnValueOnce(lookup.promise);
    await act(async () =>
      root.render(
        <ConnectedUserProvider>
          <User />
        </ConnectedUserProvider>,
      ),
    );
    expect(container.textContent).toBe('');
    await act(async () => lookup.resolve(saved));
    expect(container.textContent).toBe('bob');
    await act(async () => {
      await selection.select(null);
    });
    expect(container.textContent).toBe('Sign in online');
  });

  it('reports a credential failure to the requesting hook and retains its selected user', async () => {
    const failure = makeZerospinError('guest-credentials-unavailable');
    const onFailure = vi.fn();
    await act(async () =>
      root.render(
        <ConnectedUserProvider
          auth={{ userId: 'alice', getCredentials: () => Effect.fail(failure) }}
        >
          <AccountSession accountId="cart" onFailure={onFailure} />
        </ConnectedUserProvider>,
      ),
    );
    const getCredentials = latestSession().readCredentials;
    if (!getCredentials) throw new Error('Missing credential callback.');
    expect(await Effect.runPromise(Effect.flip(getCredentials()))).toBe(
      failure,
    );
    expect(onFailure).toHaveBeenCalledExactlyOnceWith(failure);
    expect((await selection.read()).userId).toBe('alice');
    expect(sessions).toHaveLength(1);
  });

  it('keeps the session usable after observing a startup recovery notice', async () => {
    const onFailure = vi.fn();
    await act(async () =>
      root.render(<AccountApp accountId={null} onFailure={onFailure} />),
    );
    const shell = container.querySelector('#public-counter');
    if (!(shell instanceof HTMLButtonElement)) {
      throw new Error('Missing shell.');
    }
    await act(async () => shell.click());
    expect(shell.textContent).toBe('1');
    expect(constructors.connected).not.toHaveBeenCalled();
    const notice = makeZerospinError({
      code: 'session-failed',
      message: 'Possible local-work loss.',
    });
    startupNotice = notice;
    await act(async () =>
      root.render(<AccountApp accountId="a" onFailure={onFailure} />),
    );
    const first = latestSession();
    expect(onFailure).toHaveBeenCalledExactlyOnceWith(notice);
    startupNotice = undefined;
    await act(async () => first.ready());
    expect(readSession).toBe(first);
    expect(container.querySelector('#public-counter')).toBe(shell);
    expect(shell.textContent).toBe('1');
    expect(onFailure).toHaveBeenCalledTimes(1);
  });

  it('throws the recorded startup failure to the app boundary once', async () => {
    const onFailure = vi.fn();
    const caught = vi.fn();
    await act(async () =>
      root.render(
        <UiBoundary onCatch={caught}>
          <AccountApp accountId="a" onFailure={onFailure} />
        </UiBoundary>,
      ),
    );
    expect(container.textContent).toContain('Opening account');
    const account = latestSession();
    await act(async () => account.failStartup(new Error('Startup failed')));
    expect(container.textContent).toBe('App fallback');
    expect(caught).toHaveBeenCalledOnce();
    expect(caught.mock.calls[0]?.[0]).toBe(account.store.getState().failure);
    expect(onFailure).not.toHaveBeenCalled();
    expect(sessions).toHaveLength(1);
    expect(account.initialize).toHaveBeenCalledOnce();
  });

  it.each([
    'render',
    'authored exception',
    'typed query failure',
    'suspension',
  ] as const)(
    'routes %s to the app boundary while both sessions stay ready',
    async kind => {
      const gate = Promise.withResolvers<void>();
      const resumed = vi.fn();
      const failure =
        kind === 'typed query failure'
          ? RowNotFound.make()
          : new Error('Planner exception');
      const caught = vi.fn();
      function BrokenQuery() {
        const session = useSession(accountDefinition);
        useLiveQuery({
          session,
          query: () => {
            if (kind === 'typed query failure') return Effect.fail(failure);
            if (kind === 'suspension') {
              return Effect.promise(() => gate.promise).pipe(
                Effect.tap(() => Effect.sync(resumed)),
              );
            }
            throw failure;
          },
        });
        return null;
      }

      function BrokenRender(): never {
        throw failure;
      }

      function NestedApp() {
        const account = useMockAggregateSession(accountDefinition, {
          claims: { aggregateId: 'account' },
        });
        const guest = useMockAggregateSession(guestDefinition, {
          claims: { aggregateId: 'guest' },
        });
        return (
          <SessionProvider session={account}>
            <SessionProvider session={guest}>
              <AccountState />
              <UiBoundary onCatch={caught}>
                <SessionReady definition={accountDefinition}>
                  <SessionReady definition={guestDefinition}>
                    {kind === 'render' ? <BrokenRender /> : <BrokenQuery />}
                  </SessionReady>
                </SessionReady>
              </UiBoundary>
            </SessionProvider>
          </SessionProvider>
        );
      }
      await act(async () => root.render(<NestedApp />));
      const account = sessions.find(
        session => session.sessionDefinition === accountDefinition,
      );
      const guest = sessions.find(
        session => session.sessionDefinition === guestDefinition,
      );
      if (!account || !guest) throw new Error('Missing mounted sessions.');
      await act(async () => {
        account.ready();
        account.store.setState({
          initialized: {
            db: {
              $client: { captureReadTables: (read: () => unknown) => read() },
            },
          },
        });
        guest.ready();
      });
      expect(guest.reportFailure).not.toHaveBeenCalled();
      expect(guest.store.getState().status).toBe('ready');
      if (kind === 'suspension') {
        expect(caught).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ code: 'program-must-be-synchronous' }),
        );
        await act(async () => gate.resolve());
        expect(resumed).not.toHaveBeenCalled();
      } else {
        expect(caught).toHaveBeenCalledExactlyOnceWith(failure);
      }
      expect(account.reportFailure).not.toHaveBeenCalled();
      expect(account.store.getState().status).toBe('ready');
      expect(container.textContent).toBe('readyApp fallback');
      expect(sessions).toHaveLength(2);
    },
  );

  it('shadows a ready outer session with an inactive provider for the same definition', async () => {
    function NestedApp() {
      const outer = useMockAggregateSession(accountDefinition, {
        claims: { aggregateId: 'outer' },
      });
      const inner = useMockAggregateSession(accountDefinition, () => null);
      return (
        <SessionProvider session={outer}>
          <SessionProvider session={inner}>
            <AccountState />
            <SessionReady
              definition={accountDefinition}
              fallback={<p>Inactive account</p>}
            >
              <Reader />
            </SessionReady>
          </SessionProvider>
        </SessionProvider>
      );
    }
    await act(async () => root.render(<NestedApp />));
    await act(async () => latestSession().ready());
    expect(container.textContent).toBe('inactive');
    expect(readSession).toBeNull();
    expect(constructors.connected).not.toHaveBeenCalled();
  });

  it('rotates identity without publishing stale startup results and refreshes credentials in place', async () => {
    await act(async () =>
      root.render(
        <StrictMode>
          <AccountApp accountId="a" />
        </StrictMode>,
      ),
    );
    const accountA = latestSession();
    await act(async () =>
      root.render(
        <StrictMode>
          <AccountApp accountId="b" token="second" />
        </StrictMode>,
      ),
    );
    const accountB = latestSession();
    expect(accountB).not.toBe(accountA);
    expect(accountA.dispose).toHaveBeenCalled();
    if (!accountA.readCredentials) {
      throw new Error('Missing departing credentials.');
    }
    expect(Effect.runSync(accountA.readCredentials())).toEqual({
      token: 'first',
    });
    for (const retired of sessions.slice(0, -1)) {
      expect(retired.dispose).toHaveBeenCalledTimes(1);
    }
    await act(async () => accountA.ready());
    expect(readSession).toBeNull();
    expect(container.textContent).not.toContain('Account ready');
    await act(async () => accountB.ready());
    expect(readSession).toBe(accountB);
    const previousCount = sessions.length;
    await act(async () =>
      root.render(
        <StrictMode>
          <AccountApp accountId="b" token="refreshed" />
        </StrictMode>,
      ),
    );
    expect(sessions).toHaveLength(previousCount);
    if (!accountB.readCredentials) throw new Error('Missing credentials.');
    expect(Effect.runSync(accountB.readCredentials())).toEqual({
      token: 'refreshed',
    });
    await act(async () =>
      root.render(
        <StrictMode>
          <AccountApp accountId={null} />
        </StrictMode>,
      ),
    );
    expect(accountB.dispose).toHaveBeenCalled();
    expect(container.querySelector('output')?.textContent).toBe('inactive');
    expect(container.textContent).not.toContain('Account ready');
  });

  it('uses the same reader with mock account and guest sessions, isolating account failure', async () => {
    function BrokenReader() {
      const session = useSession(accountDefinition);
      useLiveQuery({
        session,
        query: () => {
          throw new Error('Account unavailable');
        },
      });
      return null;
    }
    function MockApp({ broken = false }: { broken?: boolean }) {
      const guest = useMockAggregateSession(guestDefinition, {
        claims: { aggregateId: 'guest' },
      });
      const account = useMockAggregateSession(accountDefinition, {
        claims: { aggregateId: 'account' },
      });
      return (
        <SessionProvider session={guest}>
          <SessionProvider session={account}>
            <SessionReady
              definition={guestDefinition}
              fallback={<p>Opening guest</p>}
            >
              <PublicShell />
            </SessionReady>
            <UiBoundary>
              <SessionReady
                definition={accountDefinition}
                fallback={<p>Opening account</p>}
              >
                {broken ? <BrokenReader /> : <Reader />}
              </SessionReady>
            </UiBoundary>
          </SessionProvider>
        </SessionProvider>
      );
    }
    await act(async () => root.render(<MockApp />));
    const [guest, account] = sessions;
    if (!guest || !account) throw new Error('Missing mock sessions.');
    await act(async () => {
      guest.ready();
      account.ready();
      account.store.setState({
        initialized: {
          db: {
            $client: { captureReadTables: (read: () => unknown) => read() },
          },
        },
      });
    });
    const shell = container.querySelector('#public-counter');
    expect(readSession).toBe(account);
    await act(async () => root.render(<MockApp broken />));
    expect(container.textContent).toContain('App fallback');
    expect(container.querySelector('#public-counter')).toBe(shell);
    expect(account.reportFailure).not.toHaveBeenCalled();
    expect(guest.dispose).not.toHaveBeenCalled();
    expect(constructors.connected).not.toHaveBeenCalled();
  });
});
