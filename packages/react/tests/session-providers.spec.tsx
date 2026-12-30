import { act, Component, StrictMode, useState, type ReactNode } from 'react';

import { it } from '@effect/vitest';
// @vitest-environment jsdom
import type {
  IConnectedUserAuth,
  IConnectedUserBinding,
  IConnectedUserSelection,
} from '@zerospin/browser/connectedUser';
import { aggregateSessionRepoDbConfig } from '@zerospin/core/aggregateSession/aggregateSessionRepoDbConfig';
import { installAggregateNodeView } from '@zerospin/core/aggregateSession/installAggregateNodeView';
import { makeAggregateSession } from '@zerospin/core/aggregateSession/make/makeAggregateSession';
import { makeInitializedAggregateSession } from '@zerospin/core/aggregateSession/makeInitializedAggregateSession';
import type { IAggregateSessionDefinition } from '@zerospin/core/aggregateSession/types';
import { applyOperationTx } from '@zerospin/core/contracts/applyOperationTx';
import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import type { IAnyOperation } from '@zerospin/core/contracts/types';
import { makeTx, rehearse } from '@zerospin/core/drizzle/make/makeTx';
import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import { MonotonicFactory } from '@zerospin/core/services/MonotonicFactory';
import { PublishableKey } from '@zerospin/core/services/PublishableKey';
import { ZerospinApiUrl } from '@zerospin/core/services/ZerospinApiUrl';
import { makeServiceSessionDefinition } from '@zerospin/core/serviceSession/make/makeServiceSessionDefinition';
import { makeAggregateSessionDefinition } from '@zerospin/core/sessionDefinition/makeAggregateSessionDefinition';
import { makeSessionFailureReporter } from '@zerospin/core/sessionFailure/makeSessionFailureReporter';
import type { ISessionLifecycleState } from '@zerospin/core/sessionFailure/types';
import type { ISystem } from '@zerospin/core/system/types';
import { makeZerospinError, type IZerospinError } from '@zerospin/error';
import { makeTelemetryCollector, TelemetryCollector } from '@zerospin/logger';
import {
  ConnectedUserProvider,
  SessionProvider,
  SessionReady,
  stageAggregateSessionCommand,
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
  makeModel,
  modelRef,
  primitives,
  RowNotFound,
  whereSource,
} from '@zerospin/sdk';
import { CuidFactory } from '@zerospin/shapes';
import { eq } from 'drizzle-orm';
import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Redacted from 'effect/Redacted';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, vi } from 'vitest';
import { createStore } from 'zustand/vanilla';

import { openTestDb } from '../../../tests/support/openTestDb.ts';
import { openReplica } from '../../core/tests/nodeDb.ts';

const connected = vi.hoisted(() => vi.fn(construct));

vi.mock('@zerospin/browser/makeConnectedAggregateSession', () => ({
  makeConnectedAggregateSession: connected,
}));
vi.mock('@zerospin/browser/makeMockAggregateSession', () => ({
  makeMockAggregateSession: construct,
}));

const account = {
  identity: makeIdentity({ userId: primitives.text() }),
  systemName: 'react-lifetime',
  sessionName: 'account',
  aggregateName: 'account',
  aggregateVersion: 1,
  actorName: 'user',
  actorVersion: 1,
  models: {},
  contracts: {},
} as const;
const accountDefinition = makeAggregateSessionDefinition<ISystem>()(account);
const guestDefinition = makeAggregateSessionDefinition<ISystem>()({
  ...account,
  sessionName: 'guest',
  aggregateName: 'guest',
});
const selection = vi.hoisted(() => {
  let saved: IConnectedUserSelection;
  const listeners = new Set<() => void>();
  const select = async (userId: string | null) => {
    if (saved.userId !== userId) {
      saved = { userId, revision: saved.revision + 1 };
      for (const listener of listeners) listener();
    }
    return saved;
  };
  return {
    read: vi.fn(async () => saved),
    select,
    listeners,
    reset: () => {
      saved = { userId: null, revision: 0 };
    },
  };
});
vi.mock('@zerospin/browser/connectedUser', () => ({
  readConnectedUser: selection.read,
  selectConnectedUser: selection.select,
  subscribeConnectedUser(listener: () => void) {
    selection.listeners.add(listener);
    return () => selection.listeners.delete(listener);
  },
}));
const applicationLayer = Layer.mergeAll(
  Layer.succeed(PublishableKey, Redacted.make('pk_test')),
  Layer.succeed(ZerospinApiUrl, 'https://react-lifetime.invalid'),
);

type IFakeState = ISessionLifecycleState & { initialized: object | null };

/** Substitute browser acquisition while keeping the real provider and failure reporter. */
function makeFakeSession(inputs: {
  definition: IAggregateSessionDefinition;
  aggregateId: string;
  connectedUser?: IConnectedUserBinding;
}) {
  const startup = Promise.withResolvers<void>();
  const store = createStore<IFakeState>(() => ({
    status: 'idle',
    failure: null,
    initialized: null,
  }));
  const reportFailure = vi.fn(
    makeSessionFailureReporter({ store, onTerminalFailure: () => {} }),
  );
  return {
    sessionDefinition: inputs.definition,
    identity: { userId: inputs.connectedUser?.userId },
    aggregateId: inputs.aggregateId,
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
    ready(initialized: object = {}) {
      store.setState({ status: 'ready', initialized });
      startup.resolve();
    },
    failStartup: startup.reject,
    readCredentials: inputs.connectedUser?.getCredentials,
  };
}
type IFakeSession = ReturnType<typeof makeFakeSession>;

const sessions: IFakeSession[] = [];
let container: HTMLDivElement;
let root: Root;
const readSession = vi.fn();
const caught = vi.fn();
let startupNotice: IZerospinError | undefined;

function construct(inputs: Parameters<typeof makeFakeSession>[0]) {
  const session = makeFakeSession(inputs);
  sessions.push(session);
  return session;
}

function latestSession() {
  return sessions.at(-1)!;
}

function Reader() {
  const session = useSession(accountDefinition);
  readSession(session);
  return (
    <p>
      Account ready {session.identity.userId} / {session.aggregateId}
    </p>
  );
}

function AccountState() {
  const { isEnabled, isReady } = useSessionState(accountDefinition);
  return (
    <output>{!isEnabled ? 'inactive' : isReady ? 'ready' : 'opening'}</output>
  );
}

function PublicShell() {
  const [count, setCount] = useState(0);
  return <button onClick={() => setCount(count + 1)}>{count}</button>;
}

class UiBoundary extends Component<{
  children: ReactNode;
}> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override componentDidCatch(error: unknown) {
    caught(error);
  }

  override render() {
    return this.state.failed ? <p>App fallback</p> : this.props.children;
  }
}

const alice = {
  userId: 'alice',
  getCredentials: () => Effect.succeed({ token: 'first' }),
};
const bob = {
  userId: 'bob',
  getCredentials: () => Effect.succeed({ token: 'second' }),
};

interface IAccountProps {
  accountId?: string | null;
  onFailure?: (error: unknown) => void;
}

function AccountApp({
  auth = alice,
  ...props
}: IAccountProps & { auth?: IConnectedUserAuth }) {
  return (
    <>
      <PublicShell />
      <ConnectedUserProvider auth={auth}>
        <AccountSession {...props} />
      </ConnectedUserProvider>
    </>
  );
}

function AccountSession({ accountId = 'cart', onFailure }: IAccountProps) {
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
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  sessions.length = 0;
  selection.reset();
  startupNotice = undefined;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container, { onCaughtError: () => {} });
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

const roomDefinition = defineModel({ name: 'room', abbreviation: 'rm' });
const room = makeModel({
  definition: roomDefinition,
  version: 1,
  attributes: { state: primitives.text() },
  indexes: [],
});

const member = makeModel({
  definition: defineModel({ name: 'member', abbreviation: 'mem' }),
  version: 1,
  attributes: {
    userId: primitives.text(),
    role: primitives.text({ nullable: true }),
  },
  indexes: [],
});

function openMembers() {
  return Effect.gen(function* () {
    const models = { member, room };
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

    return { db, tables: config.schema, session, Member, read };
  });
}
const write = makeTx('changeMember')(function* (tx, operation: IAnyOperation) {
  yield* applyOperationTx({ tx, operation, appliedAt: new Date(0) });
});
const row = {
  model: member,
  modelVersion: 1,
  resourceId: 'mem_one',
} as const;
const createMember = { ...row, operationName: 'create' } as const;
const carol = {
  ...createMember,
  body: { attributes: { userId: 'Carol', role: 'admin' } },
} as const;
const remove = { ...row, operationName: 'delete', body: {} } as const;

const bobRole = (role: string | null) => ({
  attributes: { userId: 'Bob', role },
});
const updateBob = (role: string | null) =>
  ({ ...row, operationName: 'update', body: bobRole(role) }) as const;

describe('React live queries', () => {
  it.effect.each(['Service Session', 'direct models'] as const)(
    'reads a wrapped row from the selected Aggregate through $0',
    source =>
      Effect.gen(function* () {
        const sessionDefinition = makeServiceSessionDefinition({
          systemName: account.systemName,
          identity: account.identity,
          actorName: account.actorName,
          actorVersion: account.actorVersion,
          serviceName: 'directory',
          serviceVersion: 1,
          sessionName: 'directory',
          models: {},
          aggregateModels: { member },
        });
        const { models } = sessionDefinition;
        const { db } = yield* openTestDb(models);
        const store = createStore(() => ({
          status: 'ready' as const,
          failure: null,
          initialized: { db },
        }));
        const session =
          source === 'Service Session'
            ? { models, store, sessionDefinition }
            : { models, store, aggregateModels: { member } };
        for (const aggregateId of ['red', 'blue']) {
          const where = whereSource(member, {
            aggregateId,
            id: row.resourceId,
          });
          yield* write(db, {
            ...createMember,
            resourceId: where.id.eq,
            body: bobRole(aggregateId === 'red' ? 'reader' : 'writer'),
          });
        }
        function Member() {
          const { data } = useLiveQuery({
            session,
            query: db =>
              db.findFirstOrThrow(member, {
                where: whereSource(member, {
                  aggregateId: 'blue',
                  id: row.resourceId,
                }),
              }),
          });
          return (
            <p>
              {data.aggregateId} {data.resource.id} {data.resource.role}
            </p>
          );
        }
        yield* Effect.promise(async () => {
          await act(async () => root.render(<Member />));
          expect(container.textContent).toBe('blue mem_one writer');
        });
      }),
  );

  it.effect(
    'does not expose Service relationships through an Aggregate Session',
    () =>
      Effect.gen(function* () {
        const message = makeModel({
          definition: defineModel({ name: 'message', abbreviation: 'msg' }),
          version: 1,
          attributes: {
            roomId: modelRef({
              model: roomDefinition,
              relation: 'room',
              inverse: 'messages',
            }),
          },
          indexes: [],
        });
        const sessionDefinition = makeAggregateSessionDefinition<ISystem>()({
          ...account,
          serviceModels: { room, message },
        });
        const { db } = yield* openTestDb(sessionDefinition.models);
        const session = {
          sessionDefinition,
          store: createStore(() => ({
            status: 'ready' as const,
            failure: null,
            initialized: { db },
          })),
        };
        function Messages() {
          useLiveQuery({
            session,
            query: db =>
              db.findMany(message, {
                // @ts-expect-error Only the publishing Service can join messages to rooms.
                with: { room: true },
              }),
          });
          return null;
        }
        yield* Effect.promise(async () => {
          await act(async () =>
            root.render(
              <UiBoundary>
                <Messages />
              </UiBoundary>,
            ),
          );
          expect(caught).toHaveBeenCalledWith(
            expect.objectContaining({
              code: 'contract-read-relation-out-of-scope',
            }),
          );
        });
      }),
  );

  it.effect(
    'reruns only for committed changes entering or leaving the current predicate',
    () =>
      Effect.gen(function* () {
        const { db, Member, read } = yield* openMembers();
        yield* Effect.promise(async () => {
          await act(async () => root.render(<Member userId="Bob" />));
          read.mockClear();
          Effect.runSync(
            rehearse(db, tx =>
              applyOperationTx({
                tx,
                appliedAt: new Date(0),
                operation: { ...createMember, body: bobRole('admin') },
              }),
            ),
          );
          Effect.runSync(write(db, carol));
          Effect.runSync(write(db, updateBob(null))); // SQL NOT preserves unknown.
          Effect.runSync(write(db, updateBob('reader')));
          expect(read).not.toHaveBeenCalled();
          await act(() => Effect.runSync(write(db, updateBob('admin'))));
          expect(read).toHaveBeenCalledTimes(1);
          expect(container.textContent).toBe('admin');
          await act(() => Effect.runSync(write(db, updateBob('reader'))));
          expect(read).toHaveBeenCalledTimes(2);
          expect(container.textContent).toBe('missing');

          await act(async () => root.render(<Member userId="Carol" />));
          read.mockClear();
          Effect.runSync(write(db, updateBob('writer')));
          Effect.runSync(write(db, remove));
          expect(read).not.toHaveBeenCalled();
          await act(() => Effect.runSync(write(db, carol)));
          expect(read).toHaveBeenCalledTimes(1);
          expect(container.textContent).toBe('admin');
          await act(() => Effect.runSync(write(db, remove)));
          expect(read).toHaveBeenCalledTimes(2);
          expect(container.textContent).toBe('missing');
        });
      }),
  );

  it.effect(
    'keeps raw changes visible alongside tracked writes in mixed and reentrant commits',
    () =>
      Effect.gen(function* () {
        const { db, tables, Member, read } = yield* openMembers();
        yield* write(db, { ...createMember, body: bobRole('reader') });
        yield* Effect.promise(async () => {
          await act(async () => root.render(<Member userId="Bob" />));
          read.mockClear();
          // Row detail for Carol must not hide a raw update to Bob in the same commit.
          const secondCarol = { ...carol, resourceId: 'mem_two' } as const;
          const bobId = eq(tables.member.id, row.resourceId);
          const mixed = makeTx('changeMembers')(function* (tx) {
            yield* applyOperationTx({
              tx,
              operation: secondCarol,
              appliedAt: new Date(0),
            });
            tx.update(tables.member).set({ role: 'writer' }).where(bobId).run();
          });
          await act(() => Effect.runSync(mixed(db)));
          expect(read).toHaveBeenCalledTimes(1);
          expect(container.textContent).toBe('writer');

          // A listener's raw and tracked commits share the next notification.
          const stop = db.$client.subscribeToTableChanges(() => {
            stop();
            db.update(tables.member).set({ role: 'reader' }).where(bobId).run();
            Effect.runSync(
              write(db, { ...remove, resourceId: secondCarol.resourceId }),
            );
          });
          await act(() =>
            Effect.runSync(
              write(db, {
                ...secondCarol,
                operationName: 'update',
                body: { attributes: { role: 'reader' } },
              }),
            ),
          );
          expect(read).toHaveBeenCalledTimes(2);
          expect(container.textContent).toBe('missing');
        });
      }),
  );

  // 1. Stage a close. 2. Replay over another room. 3. Reject the close.
  it.effect(
    'publishes the exact command outcome and only the net room change after replay',
    () =>
      Effect.gen(function* () {
        const models = { room };
        const close = makeContract({
          definition: defineAggregateContract('close'),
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
        });

        const definition = makeAggregateSessionDefinition<ISystem>()({
          ...account,
          models,
          contracts: { close },
        });
        const db = yield* openReplica(
          models,
          aggregateSessionRepoDbConfig.tables,
        );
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
            claims: {
              aggregateId: 'one',
              identity: { userId: 'member' },
              projection: {},
              identityBindings: {},
            },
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
        const context = Context.make(CuidFactory, () =>
          Effect.succeed('close'),
        ).pipe(
          Context.add(MonotonicFactory, () => Effect.succeed('mono')),
          Context.add(TelemetryCollector, makeTelemetryCollector()),
        );
        const session = makeAggregateSession({
          sessionDefinition: definition,
          execution: {
            runSync: Effect.runSyncWith(context),
            runPromise: Effect.runPromiseWith(context),
          },
          onTerminalFailure: () => {},
        });
        session.store.setState({ status: 'ready', initialized });

        const read = vi.fn();
        const submission = { sessionId: replica.sessionId, sessionIndex: 1 };
        function Outcome(props: { sessionId: string; sessionIndex: number }) {
          const outcome = useAggregateCommandOutcome({
            session,
            submission: props,
          });
          return outcome.status === 'failed'
            ? outcome.failure.code
            : outcome.status;
        }
        function Room() {
          const { data } = useLiveQuery({
            session,
            query: reader => {
              read();
              return reader.findFirstOrThrow(room, { where: { id: 'rm_one' } });
            },
          });
          return data.state;
        }
        function RoomView(props: { sessionId: string; sessionIndex: number }) {
          return (
            <>
              <Room /> <Outcome {...props} />
            </>
          );
        }
        yield* Effect.promise(async () => {
          // 1. Siblings must each receive their own notification.
          await act(async () => root.render(<RoomView {...submission} />));
          expect(container.textContent).toBe('open unknown');
          await act(async () => {
            const staged = stageAggregateSessionCommand({
              session,
              contractName: 'close',
              payload: {},
            });
            expect(staged).toMatchObject({
              _tag: 'Success',
              success: submission,
            });
          });
          expect(container.textContent).toBe('closed pending');
          read.mockClear();
          // 2. Replay leaves the optimistic edit intact. Only rm_two changes.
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

          const next = await act(async () =>
            Effect.runSync(
              installAggregateNodeView({ ...replica, installed, delivery }),
            ),
          );
          if (next === 'gap') throw new Error('Expected a contiguous delta');
          expect(read).not.toHaveBeenCalled();
          expect(container.textContent).toBe('closed pending');

          // 3. Only the authoritative rejection reopens rm_one.
          await act(async () => {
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
                      ...submission,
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
          });
          expect(read).toHaveBeenCalledTimes(1);
          expect(container.textContent).toBe('open close-rejected');
          await act(async () =>
            root.render(<RoomView {...submission} sessionId="sesn_other" />),
          );
          expect(container.textContent).toBe('open unknown');
          await act(async () =>
            root.render(<RoomView {...submission} sessionIndex={2} />),
          );
          expect(container.textContent).toBe('open unknown');
        });
      }),
  );

  it.effect(
    'tracks the tables read for the current key and isolates a committed query failure',
    () =>
      Effect.gen(function* () {
        const { db, session, tables, read } = yield* openMembers();
        const roomId = 'rm_one' as const;
        const failure = new Error('Room unavailable');
        const timestamps = { createdAt: new Date(0), updatedAt: new Date(0) };
        db.insert(tables.room)
          .values(
            yield* room.table.encodeRow({
              ...timestamps,
              id: roomId,
              state: 'open',
            }),
          )
          .run();
        yield* write(db, { ...createMember, body: bobRole('reader') });

        function Members(props: { roomId: typeof roomId | null }) {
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
                return (yield* db.findFirstOrThrow(member)).role;
              }),
          });
          return <p>{data}</p>;
        }
        function Sibling() {
          const { data } = useLiveQuery({
            session,
            query: db => db.findFirstOrThrow(member),
          });
          return <aside>{data.role}</aside>;
        }
        function App(props: { roomId: typeof roomId | null }) {
          return (
            <>
              <UiBoundary>
                <Members {...props} />
              </UiBoundary>
              <Sibling />
            </>
          );
        }

        const role = () => container.querySelector('p')?.textContent;
        yield* Effect.promise(async () => {
          await act(async () => root.render(<App roomId={roomId} />));
          expect(role()).toBe('reader');
          await act(() =>
            db.update(tables.room).set({ state: 'closed' }).run(),
          );
          expect(role()).toBe('Closed');
          read.mockClear();
          await act(() =>
            db.update(tables.member).set({ role: 'writer' }).run(),
          );
          expect(read).not.toHaveBeenCalled();
          await act(() => db.update(tables.room).set({ state: 'open' }).run());
          expect(role()).toBe('writer');
          await act(() =>
            db.update(tables.member).set({ role: 'admin' }).run(),
          );
          expect(role()).toBe('admin');
          await act(async () => root.render(<App roomId={null} />));
          expect(role()).toBe('Choose a room');
          read.mockClear();
          await act(() =>
            db.update(tables.member).set({ role: 'guest' }).run(),
          );
          expect(read).not.toHaveBeenCalled();
          await act(async () => root.render(<App roomId={roomId} />));
          expect(role()).toBe('guest');
          await act(async () => {
            db.update(tables.room).set({ state: 'unavailable' }).run();
            db.update(tables.member).set({ role: 'owner' }).run();
          });
          expect(caught).toHaveBeenCalledExactlyOnceWith(failure);
          expect(container.querySelector('aside')?.textContent).toBe('owner');
        });
      }),
  );
});

describe('managed React sessions', () => {
  it('settles denial until the account is reopened and ignores the old session', async () => {
    await act(async () =>
      root.render(
        <UiBoundary>
          <AccountApp />
        </UiBoundary>,
      ),
    );
    const old = latestSession();
    await act(async () => old.ready());
    const denied = makeZerospinError('session-access-revoked');
    await act(async () =>
      old.reportFailure({ origin: 'session', error: denied }),
    );
    expect(caught).toHaveBeenCalledExactlyOnceWith(denied);
    expect(latestSession()).toBe(old);
    expect(container.textContent).not.toContain('Account ready');
    await act(async () => root.render(<AccountApp accountId={null} />));
    expect(old.dispose).toHaveBeenCalledOnce();
    await act(async () => root.render(<AccountApp />));
    const fresh = latestSession();
    expect(fresh).not.toBe(old);
    await act(async () => fresh.ready());
    await act(async () =>
      old.store.setState({ status: 'failed', failure: denied }),
    );
    expect(container.textContent).toContain('Account ready');
    expect(readSession).toHaveBeenLastCalledWith(fresh);
  });

  function User() {
    return <p>{useConnectedUser()?.userId ?? 'Sign in online'}</p>;
  }

  it('withholds a ready facade from another definition with the same name', async () => {
    await act(async () =>
      root.render(
        <UiBoundary>
          <AccountApp />
        </UiBoundary>,
      ),
    );
    const account = latestSession();
    account.sessionDefinition = { ...accountDefinition };
    await act(async () => account.ready());
    expect(caught).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ code: 'session-not-initialized' }),
    );
    expect(readSession).not.toHaveBeenCalled();
  });

  it('withdraws the previous account until its replacement is ready', async () => {
    await act(async () => root.render(<AccountApp />));
    const first = latestSession();
    await act(async () => first.ready());
    expect(container.textContent).toContain('Account ready alice / cart');
    await act(async () =>
      root.render(<AccountApp auth={bob} accountId="basket" />),
    );
    expect(first.dispose).toHaveBeenCalledOnce();
    expect(container.textContent).not.toContain('Account ready');
    await act(async () => latestSession().ready());
    expect(container.textContent).toContain('Account ready bob / basket');
    expect(container.textContent).not.toContain('alice');
  });

  it('gates a stale tab even after its credentials refresh', async () => {
    await act(async () => root.render(<AccountApp />));
    const session = latestSession();
    await act(async () => session.ready());
    expect(container.textContent).toContain('Account ready');
    await act(async () => {
      await selection.select('bob');
    });
    expect(session.dispose).toHaveBeenCalledOnce();
    await act(async () => root.render(<AccountApp auth={{ ...alice }} />));
    expect(container.querySelector('output')).toBeNull();
    expect(sessions).toHaveLength(1);
    expect((await selection.read()).userId).toBe('bob');
  });

  // 1. Open the saved user. 2. Clear selection before the next lookup settles.
  it.each(['resolve', 'reject'] as const)(
    'ignores a superseded offline lookup (%s)',
    async settle => {
      // 1. Initial lookup and later notifications take separate paths.
      const saved = await selection.select('bob');
      const initial = Promise.withResolvers<typeof saved>();
      selection.read.mockReturnValueOnce(initial.promise);
      await act(async () =>
        root.render(
          <ConnectedUserProvider>
            <User />
            <AccountSession />
          </ConnectedUserProvider>,
        ),
      );
      expect(container.textContent).toBe('');
      await act(async () => initial.resolve(saved));
      expect(container.textContent).toContain('bob');
      expect(latestSession().readCredentials).toBeUndefined();

      // 2. Neither stale data nor a stale error can replace the signed-out view.
      const stale = Promise.withResolvers<typeof saved>();
      selection.read.mockReturnValueOnce(stale.promise);
      const previous = await act(async () => selection.select('alice'));
      expect(container.textContent).toBe('');
      await act(async () => selection.select(null));
      await act(async () => stale[settle](previous));
      expect(container.textContent).toBe('Sign in onlineinactive');
      expect(sessions).toHaveLength(1);
    },
  );

  it.each([
    { code: 'connected-user-provider-missing', child: <AccountSession /> },
    { code: 'session-provider-missing', child: <Reader /> },
  ])('denies an unbound reader with $code', async ({ code, child }) => {
    await act(async () => root.render(<UiBoundary>{child}</UiBoundary>));
    expect(caught).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ code }),
    );
    expect(readSession).not.toHaveBeenCalled();
    expect(sessions).toHaveLength(0);
  });

  const failure = makeZerospinError('guest-credentials-unavailable');
  // 1. Request Alice’s credentials. 2. Fail after refresh or replacement.
  it.each([
    { user: alice, reports: [[failure]] },
    { user: bob, reports: [] },
  ])(
    'reports Alice’s pending credential failure only to her mounted hook (current user $user.userId)',
    async ({ user, reports }) => {
      // 1. Leave the request outstanding.
      const gate = Promise.withResolvers<void>();
      const getCredentials = vi.fn(() =>
        Effect.promise(() => gate.promise).pipe(
          Effect.andThen(Effect.fail(failure)),
        ),
      );
      const auth = { ...alice, getCredentials };
      const onFailure = vi.fn();
      await act(async () =>
        root.render(<AccountApp auth={auth} onFailure={onFailure} />),
      );
      const first = latestSession();
      const pending = Effect.runPromise(Effect.flip(first.readCredentials!()));
      expect(getCredentials).toHaveBeenCalledOnce();
      // 2. Commit the selection before releasing the failure.
      await act(async () =>
        root.render(<AccountApp auth={user} onFailure={onFailure} />),
      );
      const current = latestSession();
      expect(current === first).toBe(user === alice);
      await act(async () => current.ready());
      gate.resolve();
      expect(await pending).toBe(failure);
      expect(onFailure.mock.calls).toEqual(reports);
      expect(readSession).toHaveBeenLastCalledWith(current);
      expect((await selection.read()).userId).toBe(user.userId);
    },
  );

  it('keeps the session usable after observing a startup recovery notice', async () => {
    const onFailure = vi.fn();
    await act(async () =>
      root.render(<AccountApp accountId={null} onFailure={onFailure} />),
    );
    const shell = container.querySelector('button')!;
    await act(async () => shell.click());
    expect(shell.textContent).toBe('1');
    expect(connected).not.toHaveBeenCalled();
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
    expect(readSession).toHaveBeenLastCalledWith(first);
    expect(container.querySelector('button')).toBe(shell);
    expect(shell.textContent).toBe('1');
    expect(onFailure).toHaveBeenCalledTimes(1);
  });

  it('throws the recorded startup failure to the app boundary once', async () => {
    const onFailure = vi.fn();
    await act(async () =>
      root.render(
        <UiBoundary>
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

  function MockApp({ children = <Reader /> }: { children?: ReactNode }) {
    const account = useMockAggregateSession(accountDefinition, {
      aggregateId: 'account',
      identity: { userId: 'reader' },
    });
    const guest = useMockAggregateSession(guestDefinition, {
      aggregateId: 'guest',
      identity: { userId: 'reader' },
    });
    return (
      <SessionProvider session={account}>
        <SessionProvider session={guest}>
          <AccountState />
          <SessionReady definition={guestDefinition}>
            <PublicShell />
          </SessionReady>
          <UiBoundary>
            <SessionReady definition={accountDefinition}>
              <SessionReady definition={guestDefinition}>
                {children}
              </SessionReady>
            </SessionReady>
          </UiBoundary>
        </SessionProvider>
      </SessionProvider>
    );
  }

  const queryStore = {
    db: { $client: { captureReadTables: (read: () => unknown) => read() } },
  };
  const exception = new Error('Planner exception');
  const missing = RowNotFound.make();
  function ThrowException(): never {
    throw exception;
  }
  function Query({ query }: { query: () => Effect.Effect<unknown, unknown> }) {
    useLiveQuery({ session: useSession(accountDefinition), query });
    return null;
  }

  it.each([
    { name: 'render', child: <ThrowException />, failure: exception },
    {
      name: 'authored exception',
      child: <Query query={ThrowException} />,
      failure: exception,
    },
    {
      name: 'typed query failure',
      child: <Query query={() => Effect.fail(missing)} />,
      failure: missing,
    },
  ])(
    'routes $name to the app boundary without replacing either session',
    async ({ child, failure }) => {
      await act(async () => root.render(<MockApp />));
      const [account, guest] = sessions;
      await act(async () => guest!.ready());
      const shell = container.querySelector('button');
      expect(shell).not.toBeNull();
      expect(readSession).not.toHaveBeenCalled();
      await act(async () => account!.ready(queryStore));
      expect(readSession).toHaveBeenLastCalledWith(account);
      await act(async () => root.render(<MockApp>{child}</MockApp>));
      expect(caught).toHaveBeenCalledExactlyOnceWith(failure);
      expect(container.textContent).toBe('ready0App fallback');
      expect(container.querySelector('button')).toBe(shell);
      expect(sessions).toHaveLength(2);
      for (const session of sessions) {
        expect(session.reportFailure).not.toHaveBeenCalled();
        expect(session.dispose).not.toHaveBeenCalled();
        expect(session.store.getState().status).toBe('ready');
      }
      expect(connected).not.toHaveBeenCalled();
    },
  );

  it('interrupts a suspended query before its continuation can run', async () => {
    const gate = Promise.withResolvers<void>();
    const resumed = vi.fn();
    const query = () =>
      Effect.promise(() => gate.promise).pipe(
        Effect.tap(() => Effect.sync(resumed)),
      );
    await act(async () =>
      root.render(
        <MockApp>
          <Query query={query} />
        </MockApp>,
      ),
    );
    await act(async () => {
      for (const session of sessions) session.ready(queryStore);
    });
    expect(caught).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ code: 'program-must-be-synchronous' }),
    );
    await act(async () => gate.resolve());
    expect(resumed).not.toHaveBeenCalled();
    expect(container.textContent).toBe('ready0App fallback');
    for (const session of sessions) {
      expect(session.reportFailure).not.toHaveBeenCalled();
    }
  });

  it('shadows a ready outer session with an inactive provider for the same definition', async () => {
    function NestedApp() {
      const outer = useMockAggregateSession(accountDefinition, {
        aggregateId: 'outer',
        identity: { userId: 'reader' },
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
    expect(readSession).not.toHaveBeenCalled();
    expect(connected).not.toHaveBeenCalled();
  });

  // 1. Switch users during startup. 2. Refresh the new user in place.
  it('isolates startup and credentials across users of the same account in StrictMode', async () => {
    function App({ auth }: { auth: IConnectedUserAuth }) {
      return (
        <StrictMode>
          <AccountApp auth={auth} />
        </StrictMode>
      );
    }
    await act(async () => root.render(<App auth={alice} />));
    const first = latestSession();
    // 1. The departing session keeps its own credential callback.
    await act(async () => root.render(<App auth={bob} />));
    const current = latestSession();
    expect(current).not.toBe(first);
    for (const retired of sessions.slice(0, -1)) {
      expect(retired.dispose).toHaveBeenCalledOnce();
    }
    expect(Effect.runSync(first.readCredentials!())).toEqual({
      token: 'first',
    });
    await act(async () => first.ready());
    expect(readSession).not.toHaveBeenCalled();
    expect(container.textContent).toContain('Opening account');
    await act(async () => current.ready());
    expect(readSession).toHaveBeenLastCalledWith(current);
    // 2. Same-user refresh keeps the ready session.
    const refreshed = {
      ...bob,
      getCredentials: () => Effect.succeed({ token: 'refreshed' }),
    };
    await act(async () => root.render(<App auth={refreshed} />));
    expect(latestSession()).toBe(current);
    expect(Effect.runSync(current.readCredentials!())).toEqual({
      token: 'refreshed',
    });
  });

  // 1. Supersede B during disposal. 2. Reject A late. 3. Hide C before D starts.
  it('discards a superseded account while disposal is pending for the same user', async () => {
    await act(async () => root.render(<AccountApp accountId="a" />));
    const first = latestSession();
    // 1. The waiting owner must start only C.
    const disposal = Promise.withResolvers<void>();
    first.dispose.mockReturnValueOnce(disposal.promise);
    await act(async () => root.render(<AccountApp accountId="b" />));
    expect(first.dispose).toHaveBeenCalledOnce();
    await act(async () => root.render(<AccountApp accountId="c" />));
    expect(sessions).toHaveLength(1);
    await act(async () => disposal.resolve());
    expect(sessions).toHaveLength(2);
    expect(connected).toHaveBeenLastCalledWith(
      expect.objectContaining({ aggregateId: 'c' }),
    );
    const current = latestSession();
    await act(async () => current.ready());
    // 2. A failed after C became ready.
    await act(async () => first.failStartup(new Error('Old startup')));
    expect(first.reportFailure).not.toHaveBeenCalled();
    expect(readSession).toHaveBeenLastCalledWith(current);
    expect(container.textContent).toContain('Account ready');
    // 3. A transient read during render would leak the retired account.
    readSession.mockClear();
    await act(async () => root.render(<AccountApp accountId="d" />));
    expect(readSession).not.toHaveBeenCalled();
    expect(current.dispose).toHaveBeenCalledOnce();
    const last = latestSession();
    await act(async () => last.ready());
    expect(readSession).toHaveBeenLastCalledWith(last);
    await act(async () => root.render(<AccountApp accountId={null} />));
    expect(last.dispose).toHaveBeenCalledOnce();
    expect(container.querySelector('output')?.textContent).toBe('inactive');
    expect(container.textContent).not.toContain('Account ready');
  });
});
