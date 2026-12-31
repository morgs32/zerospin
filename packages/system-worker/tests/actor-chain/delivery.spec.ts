import { describe, expect, it } from '@effect/vitest';
import { makeProvisionedInMemorySqljsDb } from '@zerospin/core/drizzle/make/makeProvisionedInMemorySqljsDb/makeProvisionedInMemorySqljsDb';
import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';

import { flush, replay } from '../../src/actorSocket/delivery.js';
import type {
  IDelivery,
  ILive,
  IReplaying,
  IState,
} from '../../src/actorSocket/types.js';
import { actorChainDbConfig } from '../../src/actorVersionHistory/actorChainDbConfig.js';
import { AggregateActorStorage } from '../../src/AggregateActorChain/AggregateActorStorage.js';
import { toAggregateActorRow } from '../../src/AggregateActorExposedArchive/aggregateActorArchive.js';
import type { IAggregateExposedPublication } from '../../src/aggregateProjection/aggregateExposedPublication.js';

const identity = { id: 'alice' };
const key = {
  systemId: 'test',
  aggregateName: 'team',
  aggregateId: 'red',
  actorName: 'member',
  identity,
};
const sourceKey = { ...key, aggregateVersion: 1, actorVersion: 1 };
const state: IReplaying = {
  binding: 'test',
  ownerVersion: 1,
  actorVersion: 1,
  issuedNodeId: 'phone',
  nodeId: 'phone',
  sessionName: 'web',
  claims: { identity, claims: {} },
  phase: 'replaying',
};
const resume = {
  type: 'resume',
  nodeId: 'phone',
  ownerIndex: 3,
  dispositionChainHash: 'a'.repeat(64),
  outcomeIndex: 0,
} as const;
const commandResolution = {
  nodeId: 'phone',
  sessionName: 'web',
  pushIndex: 1,
  claims: { identity, aggregateId: 'red' },
  outcome: {
    _tag: 'Success' as const,
    success: { order: 17 },
    finalizedAt: new Date(123),
  },
};
const fourth = {
  aggregateIndex: 4,
  dispositionChainHash: 'b'.repeat(64),
  id: 'cmd_004',
  commandName: 'send',
  delta: { upserted: [], deleted: [] },
  commandResolution: null,
} as const;
const fifth = {
  ...fourth,
  aggregateIndex: 5,
  id: 'cmd_005',
  dispositionChainHash: 'c'.repeat(64),
} as const;
const unexpectedArchive = () => Effect.die('Unexpected Archive call');

const setup = Effect.gen(function* () {
  const db = yield* makeProvisionedInMemorySqljsDb({
    dbConfig: actorChainDbConfig,
  });
  const history = new AggregateActorStorage({
    db,
    key,
    activate: async () => {},
    commitWithRecovery: effect => effect,
    getCommandArchive: unexpectedArchive,
    getVersionArchive: unexpectedArchive,
  });
  yield* history.initializeCheckpoint({
    sourceKey,
    checkpoint: {
      caughtUpThrough: 3,
      dispositionChainHash: resume.dispositionChainHash,
    },
  });
  const events: unknown[] = [];
  let attachment: IState | null = state;
  const delivery: IDelivery<typeof sourceKey, IAggregateExposedPublication> = {
    history,
    sourceKey,
    toRow: toAggregateActorRow,
    indexField: 'aggregateIndex',
    lock: { modelNames: ['notes'], contractVersions: {} },
    connection: {
      get state() {
        return attachment;
      },
      setState(next) {
        attachment = next;
        events.push(attachment?.phase);
      },
      send(data) {
        events.push(JSON.parse(data));
      },
    },
    close: (code, reason) => {
      events.push({ code, reason });
    },
    authorize: () =>
      Effect.sync(() => {
        events.push('access');
      }),
    isCurrent: () => true,
    commitWithRecovery: effect =>
      Effect.andThen(
        Effect.sync(() => {
          events.push('armed');
        }),
        effect,
      ),
  };
  return { history, delivery, events };
});

const holdAccess = Effect.fn(function* (
  check: () => Effect.Effect<unknown, unknown>,
) {
  const checking = yield* Deferred.make<void>();
  const grant = yield* Deferred.make<void>();
  const authorize = () =>
    Effect.gen(function* () {
      yield* check();
      yield* Deferred.succeed(checking, undefined);
      yield* Deferred.await(grant);
    });
  return { checking, grant, authorize };
});

describe('Actor Chain Session delivery', () => {
  it.effect(
    'leaves an append during replay for live delivery after the captured checkpoint',
    () =>
      Effect.gen(function* () {
        const { delivery, history, events } = yield* setup;
        yield* history.appendExposedCommands({ sourceKey, commands: [fourth] });
        const { checking, grant, authorize } = yield* holdAccess(
          delivery.authorize,
        );
        const pending = yield* Effect.forkChild(
          replay({
            ...delivery,
            state,
            resume,
            authorize,
          }),
        );
        yield* Deferred.await(checking);
        yield* history.appendExposedCommands({ sourceKey, commands: [fifth] });
        expect(events).toEqual(['access']);
        yield* Deferred.succeed(grant, undefined);
        yield* Fiber.join(pending);
        expect(events).toEqual([
          'access',
          {
            type: 'commands',
            commands: [expect.objectContaining({ aggregateIndex: 4 })],
          },
          'access',
          'armed',
          {
            type: 'replay-complete',
            aggregateIndex: 4,
            dispositionChainHash: fourth.dispositionChainHash,
            outcomeIndex: 0,
          },
          'live',
        ]);
        const live = delivery.connection.state;
        expect(live).toMatchObject({
          deliveredThrough: 4,
          historyDeliveredThrough: null,
        });
        if (live?.phase !== 'live') throw new Error('Missing live attachment');
        events.length = 0;
        yield* flush({ ...delivery, state: live });
        expect(events).toEqual([
          'access',
          {
            type: 'commands',
            commands: [expect.objectContaining({ aggregateIndex: 5 })],
          },
          'live',
        ]);
        expect(delivery.connection.state).toMatchObject({
          deliveredThrough: 5,
          historyDeliveredThrough: null,
        });
      }),
  );

  it.effect(
    'resends a missing older resolution without resources and filters the suffix for this lock and Node',
    () =>
      Effect.gen(function* () {
        const { delivery, history, events } = yield* setup;
        const visible = { id: 'open', modelName: 'notes' };
        const delta = {
          upserted: [],
          deleted: [visible, { id: 'secret', modelName: 'private' }],
        };
        yield* history.appendExposedCommands({
          sourceKey,
          commands: [
            { ...fourth, delta, commandResolution },
            {
              ...fifth,
              delta,
              commandResolution: { ...commandResolution, nodeId: 'tablet' },
            },
          ],
        });
        yield* replay({
          ...delivery,
          state,
          resume: {
            ...resume,
            ownerIndex: 4,
            dispositionChainHash: fourth.dispositionChainHash,
          },
        });
        const { commandResolution: _unused, ...base } = fourth;
        expect(events).toEqual([
          'access',
          {
            type: 'commands',
            commands: [{ ...base, pushIndex: 1, failure: null }],
          },
          'access',
          {
            type: 'commands',
            commands: [
              {
                ...base,
                aggregateIndex: 5,
                id: fifth.id,
                dispositionChainHash: fifth.dispositionChainHash,
                delta: { upserted: [], deleted: [visible] },
                failure: null,
              },
            ],
          },
          'access',
          'armed',
          {
            type: 'replay-complete',
            aggregateIndex: 5,
            outcomeIndex: 1,
            dispositionChainHash: fifth.dispositionChainHash,
          },
          'live',
        ]);
      }),
  );

  for (const invalid of [
    { ...resume, ownerIndex: 2 },
    { ...resume, dispositionChainHash: '0'.repeat(64) },
  ]) {
    it.effect('rejects a conflicting checkpoint at ' + invalid.ownerIndex, () =>
      Effect.gen(function* () {
        const { delivery, events } = yield* setup;
        yield* replay({ ...delivery, state, resume: invalid });
        expect(events).toEqual([
          'access',
          {
            type: 'state-required',
            reason: 'checkpoint-conflict',
            requested: {
              aggregateIndex: invalid.ownerIndex,
              dispositionChainHash: invalid.dispositionChainHash,
            },
            retainedDispositionChainHash:
              invalid.ownerIndex === 2 ? null : resume.dispositionChainHash,
            current: {
              aggregateIndex: 3,
              dispositionChainHash: resume.dispositionChainHash,
            },
          },
          { code: 4003, reason: 'state-required' },
        ]);
      }),
    );
  }
  it.effect(
    'rejects outcomeIndex ahead of the applied prefix even when the next command resolves that push',
    () =>
      Effect.gen(function* () {
        const { delivery, events, history } = yield* setup;
        yield* history.appendExposedCommands({
          sourceKey,
          commands: [{ ...fourth, commandResolution }],
        });
        const error = yield* Effect.flip(
          replay({
            ...delivery,
            state,
            resume: { ...resume, outcomeIndex: 1 },
          }),
        );
        expect(error).toMatchObject({
          code: 'node-recovery-checkpoint-invalid',
        });
        expect(events).toEqual([]);
      }),
  );

  const live: ILive = {
    ...state,
    phase: 'live',
    deliveredThrough: 3,
    historyDeliveredThrough: 0,
    admissionPushIndex: null,
  };
  const original = {
    actorName: 'member',
    actorVersion: 1,
    aggregateVersion: 1,
    aggregateIndex: 4,
    id: fourth.id,
    commandName: 'send',
    contractVersion: 1,
    payload: null,
    sessionId: 'sesn_one',
    sessionIndex: 1,
    outcome: {
      phase: 'execution',
      _tag: 'Success',
      success: null,
      finalizedAt: new Date(0),
    },
  } as const;
  it.effect(
    'freezes both streams before one grant and checks again for later arrivals',
    () =>
      Effect.gen(function* () {
        const { delivery, events, history } = yield* setup;
        delivery.connection.setState(live);
        events.length = 0;
        yield* flush({ ...delivery, state: live });
        expect(events).toEqual([]);
        yield* history.appendOriginalCommand({
          sourceKey: key,
          command: original,
        });
        yield* history.appendExposedCommands({ sourceKey, commands: [fourth] });
        const { checking, grant, authorize } = yield* holdAccess(
          delivery.authorize,
        );
        const pending = yield* Effect.forkChild(
          flush({
            ...delivery,
            state: live,
            authorize,
          }),
        );
        yield* Deferred.await(checking);
        yield* history.appendOriginalCommand({
          sourceKey: key,
          command: { ...original, id: fifth.id, aggregateIndex: 5 },
        });
        expect(events).toEqual(['access']);
        yield* Deferred.succeed(grant, undefined);
        yield* Fiber.join(pending);
        expect(events).toEqual([
          'access',
          {
            type: 'commands',
            commands: [expect.objectContaining({ aggregateIndex: 4 })],
          },
          {
            type: 'historyCommand',
            command: expect.objectContaining({ actorCommandIndex: 1 }),
          },
          'live',
        ]);
        const next = delivery.connection.state;
        expect(next).toMatchObject({
          deliveredThrough: 4,
          historyDeliveredThrough: 1,
        });
        if (next?.phase !== 'live') throw new Error('Missing live attachment');
        events.length = 0;
        yield* flush({ ...delivery, state: next });
        expect(events).toEqual([
          'access',
          {
            type: 'historyCommand',
            command: expect.objectContaining({ actorCommandIndex: 2 }),
          },
          'live',
        ]);
        expect(delivery.connection.state).toMatchObject({
          deliveredThrough: 4,
          historyDeliveredThrough: 2,
        });
      }),
  );

  it.effect('rejects a cursor beyond either head before authorizing', () =>
    Effect.gen(function* () {
      const { delivery, events } = yield* setup;
      for (const ahead of [
        { ...live, deliveredThrough: 4 },
        { ...live, historyDeliveredThrough: 1 },
      ]) {
        const error = yield* Effect.flip(flush({ ...delivery, state: ahead }));
        expect(error).toMatchObject({ code: 'session-replay-cursor-invalid' });
      }
      expect(events).toEqual([]);
    }),
  );
  it.effect(
    'withholds both streams when the subscription changes during authorization',
    () =>
      Effect.gen(function* () {
        const { delivery, history, events } = yield* setup;
        delivery.connection.setState(live);
        events.length = 0;
        yield* history.appendOriginalCommand({
          sourceKey: key,
          command: original,
        });
        yield* history.appendExposedCommands({ sourceKey, commands: [fourth] });
        const unsubscribed = { ...live, historyDeliveredThrough: null };
        yield* flush({
          ...delivery,
          state: live,
          authorize: () =>
            Effect.sync(() => delivery.connection.setState(unsubscribed)),
          isCurrent: () => delivery.connection.state === live,
        });
        expect(events).toEqual(['live']);
        expect(delivery.connection.state).toEqual(unsubscribed);
      }),
  );

  it.effect(
    'keeps both streams available to another reader after a partial send fails',
    () =>
      Effect.gen(function* () {
        const { delivery, history, events } = yield* setup;
        yield* history.appendExposedCommands({ sourceKey, commands: [fourth] });
        yield* history.appendOriginalCommand({
          sourceKey: key,
          command: original,
        });
        delivery.connection.setState(live);
        events.length = 0;
        const broken = {
          ...delivery.connection,
          send(data: string) {
            if (JSON.parse(data).type === 'historyCommand') {
              throw new Error('disconnected');
            }
            delivery.connection.send(data);
          },
        };
        const failed = yield* Effect.exit(
          flush({ ...delivery, state: live, connection: broken }),
        );
        expect(failed._tag).toBe('Failure');
        expect(delivery.connection.state).toEqual(live);
        expect(events).toEqual([
          'access',
          expect.objectContaining({ type: 'commands' }),
        ]);
        events.length = 0;
        yield* flush({ ...delivery, state: live });
        expect(events).toEqual([
          'access',
          expect.objectContaining({ type: 'commands' }),
          expect.objectContaining({ type: 'historyCommand' }),
          'live',
        ]);
        expect(delivery.connection.state).toMatchObject({
          deliveredThrough: 4,
          historyDeliveredThrough: 1,
        });
      }),
  );

  it.effect('withholds a final page inconsistent with the captured head', () =>
    Effect.gen(function* () {
      const { delivery, history, events } = yield* setup;
      yield* history.appendExposedCommands({ sourceKey, commands: [fourth] });
      const error = yield* Effect.flip(
        replay({
          ...delivery,
          state,
          resume,
          history: {
            ...history,
            readHead: () => ({
              ownerIndex: 4,
              dispositionChainHash: 'd'.repeat(64),
            }),
          },
        }),
      );
      expect(error).toMatchObject({ code: 'session-replay-gap' });
      expect(events).toEqual([]);
    }),
  );

  it.effect(
    'authorizes empty replay and retains an active history subscription',
    () =>
      Effect.gen(function* () {
        const { delivery, events } = yield* setup;
        yield* replay({
          ...delivery,
          state: { ...state, historyDeliveredThrough: 0 },
          resume,
        });
        expect(events).toEqual([
          'access',
          'armed',
          {
            type: 'replay-complete',
            aggregateIndex: 3,
            outcomeIndex: 0,
            dispositionChainHash: resume.dispositionChainHash,
          },
          'live',
        ]);
        expect(delivery.connection.state).toMatchObject({
          historyDeliveredThrough: 0,
        });
      }),
  );
});
