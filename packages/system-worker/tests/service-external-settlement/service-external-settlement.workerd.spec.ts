import { makeNodeCommandId } from '@zerospin/core/contracts/commandIds';
import { EncodedServiceCommandSchema } from '@zerospin/core/contracts/CommandSchema';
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
import * as Schema from 'effect/Schema';
import { beforeEach, expect, it } from 'vitest';

import { prepareServiceExternalOperation } from '../../src/externalOperations/prepareExternalOperation.ts';
import {
  admitExternalContinuation,
  type IServiceExternalContinuation,
} from '../../src/ServiceChain/admitExternalContinuation.ts';
import { admitFromServiceNode } from '../../src/ServiceChain/admitFromServiceNode/admitFromServiceNode.ts';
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
const original = Schema.decodeUnknownSync(EncodedServiceCommandSchema)({
  id: makeNodeCommandId('node_external', 1),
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
});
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
      await config.managedRuntime.runPromise(
        admitFromServiceNode({
          admission: () => Effect.void,
          db,
          key,
          commands: [original],
        }),
      );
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
                  initiatingCommandId: admitted.id,
                  operationIndex,
                  operation,
                }),
              ),
            ),
        );
        operations.push({
          operationName: 'external',
          operationIndex,
          externalCommandId: prepared.externalCommandId,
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
    parentServiceIndex: evaluatedCommand.serviceIndex,
    failure: null,
    command: {
      kind: 'system',
      serviceName: original.serviceName,
      serviceVersion: original.serviceVersion,
      commandName: 'recordReservationObservation',
      contractVersion: 1,
      id: first.externalCommandId,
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
              { ...second, externalCommandId: first.externalCommandId },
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
        continuationAdmitted: false,
        externalContractName: recordReservationWork.commandName,
        externalContractVersion: recordReservationWork.version,
        payload: JSON.stringify(operation.payload),
        externalCommandId: operation.externalCommandId,
        parentServiceIndex: 1,
        serviceVersion: original.serviceVersion,
      })),
    );
    expect(operations.map(operation => operation.operationIndex)).toEqual([
      2, 7,
    ]);
    expect(first.externalCommandId).not.toBe(second.externalCommandId);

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
    db.run(
      sql`CREATE TRIGGER reject_cleanup BEFORE DELETE ON externalOperationOutbox BEGIN SELECT RAISE(ABORT, 'pending-deletion-unavailable'); END`,
    );
    await expect(config.managedRuntime.runPromise(admit)).rejects.toThrow();
    expect(db.select().from(schema.admissionPosition).get()?.lastIndex).toBe(1);
    expect(db.select().from(schema.commands).all()).toHaveLength(1);
    expect(db.select().from(schema.externalOperationOutbox).all()).toHaveLength(
      2,
    );
    db.run(sql`DROP TRIGGER reject_cleanup`);
    expect(await config.managedRuntime.runPromise(admit)).toEqual({
      serviceIndex: 2,
    });

    const remaining = db.select().from(schema.externalOperationOutbox).all();
    expect(remaining).toMatchObject([
      { externalCommandId: second.externalCommandId },
    ]);
    recordOriginalCommandOutcomeTx(db, [1], [evaluatedCommand], key);
    expect(
      db.select().from(schema.externalInvocationProgress).all(),
    ).toMatchObject([
      { serviceVersion: 1, lastEnqueueIndex: 2, acknowledgedEnqueueIndex: 1 },
    ]);
    expect(db.select().from(schema.externalOperationOutbox).all()).toEqual(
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
    expect(db.select().from(schema.externalOperationOutbox).all()).toEqual(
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
    await config.managedRuntime.runPromise(
      admitFromServiceNode({
        admission: () => Effect.void,
        db,
        key,
        commands: Array.from({ length: 63 }, (_, index) => ({
          ...original,
          id: makeNodeCommandId('node_external', index + 2),
          pushIndex: index + 2,
        })),
      }),
    );
    const admit = admitExternalContinuation({
      admission: () => Effect.void,
      db,
      key,
      submission,
      producerLease: Effect.void,
      wake: () => Effect.void,
      readPage: () => Effect.die('Expected the pending assignment'),
    });
    const before = db.select().from(schema.externalOperationOutbox).all();
    expect(
      await config.managedRuntime.runPromise(admit.pipe(Effect.flip)),
    ).toMatchObject({
      code: 'service-admission-backlog-full',
    });
    expect(db.select().from(schema.admissionPosition).get()?.lastIndex).toBe(
      64,
    );
    expect(db.select().from(schema.externalOperationOutbox).all()).toEqual(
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
        .where(eq(schema.commands.id, submission.command.id))
        .all(),
    ).toMatchObject([{ serviceIndex: 65, kind: 'system', outcome: null }]);
    expect(db.select().from(schema.externalOperationOutbox).all()).toEqual(
      before.filter(row => row.externalCommandId !== submission.command.id),
    );
  });
});
