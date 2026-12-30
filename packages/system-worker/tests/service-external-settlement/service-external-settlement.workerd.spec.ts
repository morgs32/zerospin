import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import {
  reset,
  runDurableObjectAlarm,
  runInDurableObject,
} from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import { identity } from 'effect/Function';
import { assert, beforeEach, expect, it } from 'vitest';

import { makeInvocationDispatch } from '../../src/externalOperations/makeInvocationDispatch.ts';
import {
  admitExternalContinuation,
  type IServiceExternalContinuation,
} from '../../src/ServiceChain/admitExternalContinuation.ts';
import { appendServiceCommand } from '../../src/ServiceChain/appendServiceCommand.ts';
import { compactServiceHistory } from '../../src/ServiceChain/compactServiceHistory.ts';
import { recordOriginalCommandOutcomeTx } from '../../src/ServiceChain/recordOriginalCommandOutcomeTx.ts';
import type { ServiceChain } from '../../src/ServiceChain/ServiceChain.ts';
import type { IEvaluatedServiceCommand } from '../../src/ServiceVersionChain/evaluatedServiceCommand.ts';
import { recordReservationWorkV1 as recordReservationWork } from '../declarations/contracts/recordReservationWorkV1.ts';

import config, { system } from './system.ts';

const runtime = config.managedRuntime;
let source: ReturnType<typeof env.SERVICE_CHAIN.getByName>;
const original = {
  commandName: 'performReservationWork',
  contractVersion: 1,
  payload: '{"reservationId":"rsv_parent","expiresAt":0,"mode":"noop"}',
  serviceName: 'reservations',
  serviceVersion: 1,
  kind: 'actor',
  origin: 'session',
  actorName: 'operator',
  actorVersion: 1,
  claims: { identity: { userId: 'one' }, department: 'billing' },
  nodeId: 'node_external',
  sessionName: 'operator',
  sessionId: 'sesn_external',
  sessionIndex: 1,
  pushIndex: 1,
} as const;
const first = {
  operationName: 'external',
  operationIndex: 2,
  externalContractName: recordReservationWork.commandName,
  externalContractVersion: recordReservationWork.version,
  continuation: { commandName: 'recordReservationObservation', version: 1 },
  payload: { reservationId: 'rsv_external_2' },
} as const;
const second = {
  ...first,
  operationIndex: 7,
  payload: { reservationId: 'rsv_external_7' },
};
const outcome = {
  _tag: 'Success',
  success: null,
  finalizedAt: new Date('2026-10-22T12:00:00Z'),
} as const;
const failure = {
  _tag: 'ZerospinError',
  code: 'refused',
  message: 'Refused',
  status: null,
  extra: null,
} as const;
let evaluated: Extract<
  IEvaluatedServiceCommand,
  { kind: 'actor'; origin: 'session' }
>;
let submission: IServiceExternalContinuation;

// Keep the callback transaction under this test's control until both retries finish.
const local = {
  admission: () => Effect.void,
  readSubmission: () => Effect.succeed(submission),
  commitWithRecovery: identity,
  readPage: () => Effect.die('Expected a local assignment'),
};

function readSettlement({ db, schema }: ServiceChain) {
  return {
    commands: db.select().from(schema.commands).all(),
    admitted: db.select().from(schema.admissionPosition).get(),
    finalized: db.select().from(schema.finalizedPosition).get(),
    progress: db.select().from(schema.externalInvocationProgress).all(),
    pending: db.select().from(schema.pendingExternalOperations).all(),
    outbox: db
      .select()
      .from(schema.externalOperationOutbox)
      .orderBy(schema.externalOperationOutbox.enqueueIndex)
      .all(),
  };
}

beforeEach(async () => {
  await reset();
  source = env.SERVICE_CHAIN.getByName(
    `sc_${getInstanceSystemId()}/reservations`,
  );
  const systemRepo = env.SYSTEM_REPO.getByName('system');
  expect(
    (await systemRepo.registerSystemSpec({ spec: makeSystemSpec({ system }) }))
      .result._tag,
  ).toBe('Success');
  expect((await systemRepo.initialize()).result._tag).toBe('Success');
  expect((await source.executeCommandsThrough(0)).result._tag).toBe('Success');
  await runDurableObjectAlarm(source);
  const parent = await runInDurableObject(source, async ({ db }, state) => {
    await state.storage.deleteAlarm();
    return db.transaction(tx =>
      Effect.runSync(appendServiceCommand(tx, original)),
    );
  });
  const { id, serviceIndex } = parent;
  evaluated = {
    ...original,
    actorAccess: { _tag: 'Authorized', access: {} },
    id,
    serviceIndex,
    outcome,
    operations: [first, second],
    dispositionChainHash: 'a'.repeat(64),
  };
  submission = {
    parentCommandId: id,
    operationIndex: first.operationIndex,
    parentServiceIndex: serviceIndex,
    command: {
      kind: 'continuation',
      origin: 'external',
      serviceName: original.serviceName,
      serviceVersion: original.serviceVersion,
      commandName: 'recordReservationObservation',
      contractVersion: 1,
      payload: JSON.stringify({
        payload: first.payload,
        outcome: {
          _tag: 'Success',
          success: null,
          recordedAt: '2026-10-22T12:00:00.000Z',
        },
      }),
    },
  };
});

const invalidReply = 'service-original-receipt-invalid';
const wrongInput = 'service-original-receipt-identity-mismatch';
const wrongOutput = 'service-original-output-mismatch';
const invalidOrder = 'service-original-operation-index-invalid';
const failureOutcome = {
  _tag: 'Failure',
  failure,
  finalizedAt: outcome.finalizedAt,
} as const;

it.each([
  ['no index', {}, invalidReply, [], 1],
  ['extra index', {}, invalidReply, [1, 2], 1],
  ['no output', {}, invalidReply, [1], 0],
  ['extra output', {}, invalidReply, [1], 2],
  ['missing command', {}, wrongInput, [2], 1],
  ['command id', { id: 'cmd_other' }],
  ['serviceIndex', { serviceIndex: 2 }],
  ['serviceName', { serviceName: 'other' }],
  ['serviceVersion', { serviceVersion: 2 }],
  ['commandName', { commandName: 'other' }],
  ['contractVersion', { contractVersion: 2 }],
  ['payload', { payload: '{}' }],
  ['actorName', { actorName: 'other' }],
  ['actorVersion', { actorVersion: 2 }],
  ['claims', { claims: { ...original.claims, identity: { userId: 'two' } } }],
  ['nodeId', { nodeId: 'other' }],
  ['sessionName', { sessionName: 'other' }],
  ['sessionId', { sessionId: 'sesn_other' }],
  ['sessionIndex', { sessionIndex: 2 }],
  ['pushIndex', { pushIndex: 2 }],
  ['duplicate operation', { operations: [first, first] }, invalidOrder],
  ['reversed operations', { operations: [second, first] }, invalidOrder],
  [
    'failure with operations',
    { outcome: failureOutcome },
    'service-original-output-invalid',
  ],
] as const)(
  'rejects invalid original output before dispatch (%s)',
  async (_, changed, code: string = wrongInput, indices = [1], count = 1) => {
    await runInDurableObject(source, chain => {
      const { db, key } = chain;
      const before = readSettlement(chain);
      const output = { ...evaluated, ...changed };
      const rows = Array.from({ length: count }, () => output);
      expect(() =>
        recordOriginalCommandOutcomeTx(db, indices, rows, key),
      ).toThrowError(expect.objectContaining({ code }));
      expect(readSettlement(chain)).toEqual(before);
    });
  },
);

it('cannot finalize past a pending predecessor', async () => {
  await runInDurableObject(source, chain => {
    const { db, key } = chain;
    const next = { ...original, sessionIndex: 2, pushIndex: 2 };
    const admitted = db.transaction(tx =>
      Effect.runSync(appendServiceCommand(tx, next)),
    );
    const output = { ...evaluated, ...admitted };
    const before = readSettlement(chain);
    const code = 'service-original-predecessor-pending';
    expect(() =>
      recordOriginalCommandOutcomeTx(db, [2], [output], key),
    ).toThrowError(expect.objectContaining({ code }));
    expect(readSettlement(chain)).toEqual(before);
  });
});

const unavailable = 'external-admitted-command-unavailable';
const invalid = 'external-continuation-invalid';
const mismatch = 'external-continuation-assignment-mismatch';
it.each([
  ['parent id', { parentCommandId: 'cmd_other' }, {}],
  ['parent position', { parentServiceIndex: 7 }, {}],
  ['operation', { operationIndex: 3 }, {}, unavailable],
  ['negative operation', { operationIndex: -1 }, {}, invalid],
  ['serviceName', {}, { serviceName: 'other' }],
  ['serviceVersion', {}, { serviceVersion: 2 }],
  ['commandName', {}, { commandName: 'createReservation' }],
  ['contractVersion', {}, { contractVersion: 2 }],
  ['different frozen input', {}, { payload: '{}' }],
  ['other assignment', { operationIndex: second.operationIndex }, {}],
] as const)(
  'rejects a continuation with invalid %s without consuming its assignment',
  async (_, changed, command, code: string = mismatch) => {
    const before = await runInDurableObject(source, chain => {
      recordOriginalCommandOutcomeTx(chain.db, [1], [evaluated], chain.key);
      return readSettlement(chain);
    });
    const { result } = await source.admitExternalContinuation({
      ...submission,
      ...changed,
      command: { ...submission.command, ...command },
    });
    expect(result).toMatchObject({ _tag: 'Failure', failure: { code } });
    expect(await runInDurableObject(source, readSettlement)).toEqual(before);
  },
);

it.each([
  { name: 'before the sent index', acknowledgedEnqueueIndex: 0 },
  { name: 'fractional', acknowledgedEnqueueIndex: 1.5 },
  { name: 'past the tail', acknowledgedEnqueueIndex: 3 },
  { name: 'missing cursor', acknowledgedEnqueueIndex: 1, dropCursor: true },
])(
  'retains every request on invalid enqueue acknowledgement ($name)',
  async ({ acknowledgedEnqueueIndex, dropCursor }) => {
    await runInDurableObject(source, async chain => {
      const { db, key, schema } = chain;
      recordOriginalCommandOutcomeTx(db, [1], [evaluated], key);
      const progress = schema.externalInvocationProgress;
      const outbox = schema.externalOperationOutbox;
      const pending: Effect.Effect<void, unknown>[] = [];
      const before = readSettlement(chain);
      const dispatch = makeInvocationDispatch({
        db,
        progress,
        outbox,
        progressVersion: progress.serviceVersion,
        outboxVersion: outbox.serviceVersion,
        enqueue: () => {
          if (dropCursor) {
            db.delete(progress).run();
          }
          return Effect.succeed({ acknowledgedEnqueueIndex });
        },
        background: effect => pending.push(effect),
      });
      Effect.runSync(dispatch.deliver);
      const [delivery] = pending;
      assert.isDefined(delivery);
      const exit = await runtime.runPromise(Effect.exit(delivery));
      const error = { code: 'external-invocation-enqueue-ack-invalid' };
      expect(exit).toMatchObject({
        _tag: 'Failure',
        cause: { reasons: [{ _tag: 'Fail', error }] },
      });
      expect(readSettlement(chain)).toEqual({
        ...before,
        progress: dropCursor ? [] : before.progress,
      });
    });
  },
);

it.each(['parent', 'assignment', 'outcome'])(
  'rejects a changed %s while reading the frozen external input',
  async changed => {
    await runInDurableObject(source, async chain => {
      const { db, key, schema } = chain;
      recordOriginalCommandOutcomeTx(db, [1], [evaluated], key);
      const readSubmission = () =>
        Effect.sync(() => {
          if (changed === 'parent') {
            db.update(schema.commands).set({ id: 'cmd_other' }).run();
          } else if (changed === 'outcome') {
            db.update(schema.commands).set({ outcome: '{}' }).run();
          } else {
            db.update(schema.pendingExternalOperations)
              .set({ parentServiceIndex: 2 })
              .run();
          }
          return submission;
        });
      const exit = await runtime.runPromise(
        Effect.exit(
          admitExternalContinuation({
            db,
            key,
            submission,
            ...local,
            readSubmission,
          }),
        ),
      );
      expect(exit).toMatchObject({
        _tag: 'Failure',
        cause: { reasons: [{ _tag: 'Fail', error: { code: mismatch } }] },
      });
      const retained = readSettlement(chain);
      expect(retained.commands).toHaveLength(1);
      expect(retained.admitted?.lastIndex).toBe(1);
      expect(retained.pending).toHaveLength(2);
    });
  },
);

// 1. Abort cleanup. 2. Race two grants. 3. Verify the original retry.
it('retains both requests and settles once after cleanup rollback and competing retries', async () => {
  await runInDurableObject(source, async chain => {
    const { db, key, schema } = chain;
    recordOriginalCommandOutcomeTx(db, [1], [evaluated], key);
    const progress = schema.externalInvocationProgress;
    db.update(progress).set({ acknowledgedEnqueueIndex: 1 }).run();
    const before = readSettlement(chain);
    expect(before.outbox).toEqual(
      [first, second].map((operation, i) => ({
        enqueueIndex: i + 1,
        externalContractName: operation.externalContractName,
        externalContractVersion: operation.externalContractVersion,
        payload: JSON.stringify(operation.payload),
        parentCommandId: evaluated.id,
        operationIndex: operation.operationIndex,
        parentServiceIndex: 1,
        serviceVersion: 1,
      })),
    );
    // 1 — Losing cleanup must also undo admission.
    const input = { db, key, submission, ...local };
    const admit = admitExternalContinuation(input);
    db.run(
      sql`CREATE TRIGGER reject_cleanup BEFORE DELETE ON pendingExternalOperations BEGIN SELECT RAISE(ABORT, 'pending-deletion-unavailable'); END`,
    );
    const exit = await runtime.runPromise(Effect.exit(admit));
    const message = expect.stringContaining('pending-deletion-unavailable');
    const defect = { name: 'DrizzleQueryError', cause: { message } };
    expect(exit).toMatchObject({
      _tag: 'Failure',
      cause: { reasons: [{ _tag: 'Die', defect }] },
    });
    expect(readSettlement(chain)).toEqual(before);
    db.run(sql`DROP TRIGGER reject_cleanup`);
    // 2 — Both callbacks must observe the assignment before either commits.
    const both = Promise.withResolvers<void>();
    let grants = 0;
    const admission = () =>
      Effect.promise(() => {
        if (++grants === 2) {
          both.resolve();
        }
        return both.promise;
      });
    const retry = admitExternalContinuation({ ...input, admission });
    const callbacks = await runtime.runPromise(
      Effect.all([retry, retry], { concurrency: 'unbounded' }),
    );
    expect(callbacks).toEqual([{ serviceIndex: 2 }, { serviceIndex: 2 }]);
    const settled = readSettlement(chain);
    expect(settled.commands).toMatchObject([
      before.commands[0],
      {
        id: expect.stringMatching(/^cmd_reservations_/),
        serviceIndex: 2,
        payload: submission.command.payload,
        sourceIndex: evaluated.serviceIndex,
        operationIndex: first.operationIndex,
      },
    ]);
    expect(settled.admitted?.lastIndex).toBe(2);
    expect(settled.outbox).toEqual(before.outbox);
    expect(settled.pending).toMatchObject([
      { parentCommandId: evaluated.id, operationIndex: second.operationIndex },
    ]);
    expect(settled.progress).toEqual([
      { serviceVersion: 1, lastEnqueueIndex: 2, acknowledgedEnqueueIndex: 1 },
    ]);
    // 3 — A redelivery must not re-enqueue settled work.
    recordOriginalCommandOutcomeTx(db, [1], [evaluated], key);
    expect(readSettlement(chain)).toEqual(settled);
    const finalizedAt = new Date(outcome.finalizedAt.getTime() + 1);
    const changed = { ...evaluated, outcome: { ...outcome, finalizedAt } };
    expect(() =>
      recordOriginalCommandOutcomeTx(db, [1], [changed], key),
    ).toThrowError(expect.objectContaining({ code: wrongOutput }));
    expect(readSettlement(chain)).toEqual(settled);
  });
});

// 1. Fill the backlog. 2. Compact the prefix and retry.
it('keeps acknowledged work pending under backpressure and admits it once space opens', async () => {
  await runInDurableObject(source, async chain => {
    const { db, key, schema } = chain;
    recordOriginalCommandOutcomeTx(db, [1], [evaluated], key);
    const progress = schema.externalInvocationProgress;
    db.update(progress).set({ acknowledgedEnqueueIndex: 1 }).run();
    // 1 — All 64 positions are occupied.
    db.transaction(tx => {
      for (let pushIndex = 2; pushIndex <= 64; pushIndex++) {
        Effect.runSync(
          appendServiceCommand(tx, {
            ...original,
            sessionIndex: pushIndex,
            pushIndex,
          }),
        );
      }
    });
    const admit = admitExternalContinuation({ db, key, submission, ...local });
    const before = readSettlement(chain);
    expect(before.admitted?.lastIndex).toBe(64);
    const exit = await runtime.runPromise(Effect.exit(admit));
    const error = {
      code: 'service-admission-backlog-full',
      extra: { retryable: true },
    };
    expect(exit).toMatchObject({
      _tag: 'Failure',
      cause: { reasons: [{ _tag: 'Fail', error }] },
    });
    expect(readSettlement(chain)).toEqual(before);
    // 2 — Publication frees one position.
    db.transaction(tx => {
      tx.update(schema.replaySubscribers)
        .set({ acknowledgedServiceIndex: 1 })
        .run();
      compactServiceHistory(tx);
    });
    expect(await runtime.runPromise(admit)).toEqual({ serviceIndex: 65 });
    const after = readSettlement(chain);
    expect(
      after.commands.filter(row => row.operationIndex === first.operationIndex),
    ).toMatchObject([
      {
        serviceIndex: 65,
        sourceIndex: evaluated.serviceIndex,
        kind: 'continuation',
        origin: 'external',
        payload: submission.command.payload,
        outcome: null,
      },
    ]);
    expect(after.pending).toEqual(
      before.pending.filter(row => row.operationIndex !== first.operationIndex),
    );
  });
});
