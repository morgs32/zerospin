import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import {
  reset,
  runDurableObjectAlarm,
  runInDurableObject,
} from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { eq, sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import { beforeEach, expect, it } from 'vitest';

import { prepareServiceExternalOperation } from '../../src/externalOperations/prepareExternalOperation.ts';
import {
  admitExternalContinuation,
  type IServiceExternalContinuation,
} from '../../src/ServiceChain/admitExternalContinuation.ts';
import { appendServiceCommand } from '../../src/ServiceChain/appendServiceCommand.ts';
import { compactServiceHistory } from '../../src/ServiceChain/compactServiceHistory.ts';
import { readServiceCommandOccurrence } from '../../src/ServiceChain/readServiceCommandOccurrence.ts';
import { recordOriginalCommandOutcomeTx } from '../../src/ServiceChain/recordOriginalCommandOutcomeTx.ts';
import {
  advanceDispositionChainHash,
  genesisDispositionChainHash,
} from '../../src/serviceDispositionChainHash/serviceDispositionChainHash.ts';
import type { IEvaluatedServiceCommand } from '../../src/ServiceVersionChain/evaluatedServiceCommand.ts';
import { recordReservationWorkDefinitionV1 as recordReservationWorkDefinition } from '../declarations/contracts/recordReservationWorkDefinitionV1.ts';
import { recordReservationWorkV1 as recordReservationWork } from '../declarations/contracts/recordReservationWorkV1.ts';

import config, { system } from './system.ts';

let source: ReturnType<typeof env.SERVICE_CHAIN.getByName>;
const original = {
  commandName: 'performReservationWork',
  contractVersion: 1,
  payload: JSON.stringify({
    reservationId: 'rsv_parent',
    expiresAt: 60_000,
    mode: 'noop',
  }),
  serviceName: 'reservations',
  serviceVersion: 1,
  kind: 'actor',
  actorName: 'operator',
  actorVersion: 1,
  claims: { userId: 'one', department: 'billing' },
  nodeId: 'node_external',
  sessionName: 'operator',
  pushIndex: 1,
} as const;
const finalizedAt = new Date('2026-10-22T12:00:00Z');
let evaluatedCommand: IEvaluatedServiceCommand;
let submission: IServiceExternalContinuation;
let operations: Extract<
  IEvaluatedServiceCommand['operations'][number],
  { operationName: 'external' }
>[];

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

  ({ evaluatedCommand, operations } = await runInDurableObject(
    source,
    async ({ db, key, schema }, { storage }) => {
      db.transaction(tx => Effect.runSync(appendServiceCommand(tx, original)));
      const row = db.select().from(schema.commands).get();
      if (row === undefined) expect.fail('Expected an admitted command');
      const admitted = readServiceCommandOccurrence(row, key);
      const operations: Extract<
        IEvaluatedServiceCommand['operations'][number],
        { operationName: 'external' }
      >[] = [];
      for (const operationIndex of [2, 7]) {
        const prepared = await config.managedRuntime.runPromise(
          recordReservationWorkDefinition.externalOperation
            .make({
              payload: { reservationId: `rsv_external_${operationIndex}` },
            })
            .pipe(
              Effect.flatMap(operation =>
                prepareServiceExternalOperation({
                  serviceRelease: system.services.reservations.releases[1],

                  operationIndex,
                  operation,
                }),
              ),
            ),
        );
        operations.push({
          operationName: 'external',
          operationIndex,
          externalContractName: prepared.externalContractName,
          externalContractVersion: prepared.externalContractVersion,
          payload: prepared.payload,
        });
      }
      await storage.deleteAlarm();
      const outcome: IEvaluatedServiceCommand['outcome'] = {
        result: { _tag: 'Success', success: null },
        finalizedAt,
      };
      return {
        operations,
        evaluatedCommand: {
          ...admitted,
          outcome,
          dispositionChainHash: advanceDispositionChainHash({
            previousDispositionChainHash: genesisDispositionChainHash(),
            serviceIndex: admitted.serviceIndex,
            commandId: admitted.id,
            outcome,
          }),
          operations,
        },
      };
    },
  ));
  const first = operations[0];
  if (!first) expect.fail('Expected the first assignment');
  submission = {
    parentCommandId: evaluatedCommand.id,
    operationIndex: first.operationIndex,
    parentServiceIndex: evaluatedCommand.serviceIndex,
    failure: null,
    command: {
      kind: 'system',
      serviceName: original.serviceName,
      serviceVersion: original.serviceVersion,
      commandName: 'recordReservationObservation',
      contractVersion: 1,
      payload: JSON.stringify({
        reservationId: 'rsv_external_2',
        observation: 'Success',
      }),
    },
  };
});

it('retains complete pending requests with the original outcome and does not allocate new enqueue indexes on retry', async () => {
  const [first, second] = operations;
  if (first === undefined || second === undefined) {
    expect.fail('Expected two prepared invocations');
  }
  await runInDurableObject(source, async ({ db, schema, key }) => {
    expect(() =>
      recordOriginalCommandOutcomeTx(
        db,
        [1],
        [
          {
            ...evaluatedCommand,
            operations: [
              first,
              { ...second, operationIndex: first.operationIndex },
            ],
          },
        ],
        key,
      ),
    ).toThrow();
    expect(
      db
        .select({ outcome: schema.commands.outcome })
        .from(schema.commands)
        .all(),
    ).toEqual([{ outcome: null }]);
    expect(db.select().from(schema.externalOperationOutbox).all()).toEqual([]);
    expect(() =>
      recordOriginalCommandOutcomeTx(
        db,
        [1],
        [{ ...evaluatedCommand, payload: '{"mismatch":true}' }],
        key,
      ),
    ).toThrowError(
      expect.objectContaining({
        code: 'service-original-receipt-identity-mismatch',
      }),
    );

    recordOriginalCommandOutcomeTx(db, [1], [evaluatedCommand], key);
    expect(
      db
        .select()
        .from(schema.externalOperationOutbox)
        .orderBy(schema.externalOperationOutbox.enqueueIndex)
        .all(),
    ).toEqual(
      operations.map((operation, i) => ({
        enqueueIndex: i + 1,
        externalContractName: recordReservationWork.commandName,
        externalContractVersion: recordReservationWork.version,
        payload: JSON.stringify(operation.payload),
        parentCommandId: evaluatedCommand.id,
        operationIndex: operation.operationIndex,
        parentServiceIndex: 1,
        serviceVersion: original.serviceVersion,
      })),
    );
    expect(operations.map(operation => operation.operationIndex)).toEqual([
      2, 7,
    ]);

    const admit = admitExternalContinuation({
      admission: () => Effect.void,
      db,
      key,
      submission,
      producerLease: Effect.void,
      wake: () => Effect.void,
      readPage: () => Effect.die('Expected the pending assignment'),
    });
    db.update(schema.externalInvocationProgress)
      .set({ acknowledgedEnqueueIndex: 1 })
      .where(eq(schema.externalInvocationProgress.serviceVersion, 1))
      .run();
    const positionBefore = db.select().from(schema.admissionPosition).get();
    db.run(
      sql`CREATE TRIGGER reject_cleanup BEFORE DELETE ON pendingExternalOperations BEGIN SELECT RAISE(ABORT, 'pending-deletion-unavailable'); END`,
    );
    await expect(config.managedRuntime.runPromise(admit)).rejects.toThrow();
    expect(db.select().from(schema.admissionPosition).get()).toEqual(
      positionBefore,
    );
    expect(db.select().from(schema.commands).all()).toHaveLength(1);
    expect(db.select().from(schema.externalOperationOutbox).all()).toHaveLength(
      2,
    );
    db.run(sql`DROP TRIGGER reject_cleanup`);
    const callbacks = await config.managedRuntime.runPromise(
      Effect.all([admit, admit], { concurrency: 'unbounded' }),
    );
    expect(callbacks).toEqual([{ serviceIndex: 2 }, { serviceIndex: 2 }]);
    const child = db
      .select()
      .from(schema.commands)
      .where(eq(schema.commands.serviceIndex, 2))
      .get();
    expect(child).toMatchObject({
      id: expect.stringMatching(/^cmd_reservations_/),
      parentCommandId: evaluatedCommand.id,
      operationIndex: first.operationIndex,
    });
    expect(db.select().from(schema.admissionPosition).get()?.lastIndex).toBe(2);

    expect(db.select().from(schema.externalOperationOutbox).all()).toHaveLength(
      2,
    );
    const remaining = db.select().from(schema.pendingExternalOperations).all();
    expect(remaining).toMatchObject([
      {
        parentCommandId: evaluatedCommand.id,
        operationIndex: second.operationIndex,
      },
    ]);
    recordOriginalCommandOutcomeTx(db, [1], [evaluatedCommand], key);
    expect(
      db.select().from(schema.externalInvocationProgress).all(),
    ).toMatchObject([
      { serviceVersion: 1, lastEnqueueIndex: 2, acknowledgedEnqueueIndex: 1 },
    ]);
    expect(db.select().from(schema.pendingExternalOperations).all()).toEqual(
      remaining,
    );
    expect(() =>
      recordOriginalCommandOutcomeTx(
        db,
        [1],
        [
          {
            ...evaluatedCommand,
            outcome: {
              ...evaluatedCommand.outcome,
              finalizedAt: new Date(finalizedAt.getTime() + 1),
            },
          },
        ],
        key,
      ),
    ).toThrowError(
      expect.objectContaining({ code: 'service-original-output-mismatch' }),
    );
    expect(db.select().from(schema.pendingExternalOperations).all()).toEqual(
      remaining,
    );
  });
});

it('keeps an acknowledged assignment pending under admission backpressure and admits the same continuation once space opens', async () => {
  await runInDurableObject(source, async ({ db, key, schema }) => {
    recordOriginalCommandOutcomeTx(db, [1], [evaluatedCommand], key);
    db.update(schema.externalInvocationProgress)
      .set({ acknowledgedEnqueueIndex: 1 })
      .where(eq(schema.externalInvocationProgress.serviceVersion, 1))
      .run();
    db.transaction(tx => {
      for (let index = 2; index <= 64; index++) {
        Effect.runSync(
          appendServiceCommand(tx, { ...original, pushIndex: index }),
        );
      }
    });
    const admit = admitExternalContinuation({
      admission: () => Effect.void,
      db,
      key,
      submission,
      producerLease: Effect.void,
      wake: () => Effect.void,
      readPage: () => Effect.die('Expected the pending assignment'),
    });
    const before = db.select().from(schema.pendingExternalOperations).all();
    expect(
      await config.managedRuntime.runPromise(admit.pipe(Effect.flip)),
    ).toMatchObject({
      code: 'service-admission-backlog-full',
    });
    expect(db.select().from(schema.admissionPosition).get()?.lastIndex).toBe(
      64,
    );
    expect(db.select().from(schema.pendingExternalOperations).all()).toEqual(
      before,
    );
    db.transaction(tx => {
      tx.update(schema.replaySubscribers)
        .set({ acknowledgedServiceIndex: 1 })
        .where(eq(schema.replaySubscribers.serviceVersion, 1))
        .run();
      compactServiceHistory(tx);
    });
    expect(await config.managedRuntime.runPromise(admit)).toEqual({
      serviceIndex: 65,
    });
    expect(
      db
        .select()
        .from(schema.commands)
        .where(eq(schema.commands.operationIndex, submission.operationIndex))
        .all(),
    ).toMatchObject([{ serviceIndex: 65, kind: 'system', outcome: null }]);
    expect(db.select().from(schema.pendingExternalOperations).all()).toEqual(
      before.filter(row => row.operationIndex !== submission.operationIndex),
    );
  });
});
