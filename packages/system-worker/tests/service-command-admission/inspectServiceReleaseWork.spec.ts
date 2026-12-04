import { makeProvisionedInMemorySqljsDb } from '@zerospin/core/drizzle/make/makeProvisionedInMemorySqljsDb/makeProvisionedInMemorySqljsDb';
import * as Effect from 'effect/Effect';
import { expect, it, vi } from 'vitest';

import { appendServiceCommand } from '../../src/ServiceChain/appendServiceCommand.ts';
import { compactServiceHistory } from '../../src/ServiceChain/compactServiceHistory.ts';
import { inspectWork } from '../../src/ServiceChain/inspectWork.ts';
import { recordOriginalCommandOutcomeTx } from '../../src/ServiceChain/recordOriginalCommandOutcomeTx.ts';
import { serviceChainDbConfig } from '../../src/ServiceChain/serviceChainDbConfig.ts';

vi.mock('../../src/ServiceVersionRepo/getServiceVersionRepo.js', () => ({
  getServiceVersionRepo() {
    return Effect.succeed({
      inspectPendingInvocations: () =>
        Promise.reject(new Error('executor unavailable')),
    });
  },
}));

it('reports the unavailable ServiceVersionRepo alongside a pending enqueue and after its assignment drains', async () => {
  const db = await Effect.runPromise(
    makeProvisionedInMemorySqljsDb({ dbConfig: serviceChainDbConfig }),
  );
  const key = { systemId: 'system', serviceName: 'reservations' };
  const { externalInvocationProgress, externalOperationOutbox } =
    serviceChainDbConfig.schema;
  db.insert(externalInvocationProgress)
    .values({
      serviceVersion: 2,
      lastEnqueueIndex: 1,
      acknowledgedEnqueueIndex: 0,
    })
    .run();
  const assignment = await Effect.runPromise(
    serviceChainDbConfig.tables.externalOperationOutbox.encodeRow({
      serviceVersion: 2,
      enqueueIndex: 1,
      externalCommandId: 'cmd_lookup',
      externalContractName: 'lookup',
      externalContractVersion: 1,
      payload: {},
      parentServiceIndex: 7,
      continuationAdmitted: false,
    }),
  );
  db.insert(externalOperationOutbox).values(assignment).run();

  const unavailable = {
    step: 'executor-inspection-unavailable',
    executorRepoName: 'svr_system/reservations/2',
  };
  expect(await Effect.runPromise(inspectWork(db, key, 2))).toEqual([
    {
      step: 'assignment-awaiting-enqueue-acknowledgement',
      externalCommandId: 'cmd_lookup',
      enqueueIndex: 1,
      serviceIndex: 7,
    },
    unavailable,
  ]);

  db.transaction(tx => {
    tx.update(externalInvocationProgress)
      .set({ acknowledgedEnqueueIndex: 1 })
      .run();
    tx.delete(externalOperationOutbox).run();
  });
  expect(await Effect.runPromise(inspectWork(db, key, 2))).toEqual([
    unavailable,
  ]);
});

it('tracks an ordinary delivery and its continuation after the parent leaves the ServiceChain', async () => {
  const db = await Effect.runPromise(
    makeProvisionedInMemorySqljsDb({ dbConfig: serviceChainDbConfig }),
  );
  const key = { systemId: 'system', serviceName: 'reservations' };
  const table = serviceChainDbConfig.schema.commandOperationOutbox;
  const row = await Effect.runPromise(
    serviceChainDbConfig.tables.commandOperationOutbox.encodeRow({
      serviceVersion: 1,
      serviceIndex: 7,
      operationIndex: 0,
      command: {
        type: 'service',
        command: {
          kind: 'system',
          id: 'cmd_deliver',
          serviceName: 'reservations',
          serviceVersion: 2,
          commandName: 'reserve',
          contractVersion: 1,
          payload: '{}',
        },
        continuation: {
          id: 'cmd_continue',
          ownerVersion: 1,
          declaration: { commandName: 'order', operationKey: 'reserve' },
        },
      },
      destinationOutcome: null,
      continuationFailure: null,
    }),
  );
  db.insert(table).values(row).run();

  expect(await Effect.runPromise(inspectWork(db, key, 2))).toEqual([
    {
      step: 'recorded-command-awaiting-destination-outcome',
      commandId: 'cmd_deliver',
      serviceIndex: 7,
    },
  ]);
  expect(await Effect.runPromise(inspectWork(db, key, 1))).toEqual([
    {
      step: 'recorded-command-awaiting-destination-outcome',
      commandId: 'cmd_deliver',
      serviceIndex: 7,
    },
    {
      step: 'ordinary-continuation-awaiting-destination-outcome',
      commandId: 'cmd_continue',
      serviceIndex: 7,
    },
  ]);

  db.update(table)
    .set({
      destinationOutcome: JSON.stringify({
        result: { _tag: 'Success', success: null },
        finalizedAt: '2026-12-04T00:00:00.000Z',
      }),
    })
    .run();
  expect(await Effect.runPromise(inspectWork(db, key, 2))).toEqual([]);
  expect(await Effect.runPromise(inspectWork(db, key, 1))).toEqual([
    {
      step: 'ordinary-continuation-awaiting-admission',
      commandId: 'cmd_continue',
      serviceIndex: 7,
    },
  ]);
});

it('reports a cross-Service delivery with no continuation on its emitting release after compaction', async () => {
  const db = await Effect.runPromise(
    makeProvisionedInMemorySqljsDb({ dbConfig: serviceChainDbConfig }),
  );
  const key = { systemId: 'system', serviceName: 'reservations' };
  const parent = db.transaction(tx =>
    Effect.runSync(
      appendServiceCommand(tx, {
        kind: 'system',
        id: 'cmd_parent',
        serviceName: key.serviceName,
        serviceVersion: 1,
        commandName: 'reserve',
        contractVersion: 1,
        payload: '{}',
      }),
    ),
  );
  recordOriginalCommandOutcomeTx(
    db,
    [parent.serviceIndex],
    [
      {
        ...parent,
        dispositionChainHash: '0'.repeat(64),
        outcome: {
          result: { _tag: 'Success', success: null },
          finalizedAt: new Date(0),
        },
        operations: [
          {
            operationName: 'command',
            operationIndex: 0,
            command: {
              type: 'service',
              command: {
                kind: 'system',
                id: 'cmd_charge',
                serviceName: 'payments',
                serviceVersion: 2,
                commandName: 'charge',
                contractVersion: 1,
                payload: '{}',
              },
            },
          },
        ],
      },
    ],
    key,
  );
  db.transaction(tx => {
    tx.insert(serviceChainDbConfig.schema.replaySubscribers)
      .values({
        serviceVersion: 1,
        listed: true,
        acknowledgedServiceIndex: parent.serviceIndex,
        initializationThroughIndex: 0,
        pendingBranchFloor: null,
      })
      .run();
    compactServiceHistory(tx);
  });

  expect(db.select().from(serviceChainDbConfig.schema.commands).all()).toEqual(
    [],
  );
  expect(await Effect.runPromise(inspectWork(db, key, 1))).toEqual([
    {
      step: 'recorded-command-awaiting-destination-outcome',
      commandId: 'cmd_charge',
      serviceIndex: parent.serviceIndex,
    },
  ]);
  expect(await Effect.runPromise(inspectWork(db, key, 2))).toEqual([]);
});
