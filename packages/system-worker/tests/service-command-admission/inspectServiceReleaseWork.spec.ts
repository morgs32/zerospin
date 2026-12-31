import { it } from '@effect/vitest';
import { makeProvisionedInMemorySqljsDb } from '@zerospin/core/drizzle/make/makeProvisionedInMemorySqljsDb/makeProvisionedInMemorySqljsDb';
import * as Effect from 'effect/Effect';
import { describe, expect, vi } from 'vitest';

import { encodeSettlementColumns } from '../../src/commandOperations/settlementStorage.ts';
import { inspectWork } from '../../src/ServiceChain/inspectWork.ts';
import { serviceChainDbConfig } from '../../src/ServiceChain/serviceChainDbConfig.ts';

vi.mock('../../src/ServiceVersionRepo/getServiceVersionRepo.js', () => ({
  getServiceVersionRepo() {
    return Effect.succeed({
      inspectPendingInvocations: () =>
        Promise.reject(new Error('executor unavailable')),
    });
  },
}));

const key = { systemId: 'system', serviceName: 'reservations' };
const openChain = makeProvisionedInMemorySqljsDb({
  dbConfig: serviceChainDbConfig,
});

describe('Service release work', () => {
  it.effect(
    'reports the unavailable ServiceVersionRepo alongside a pending enqueue and after its assignment drains',
    () =>
      Effect.gen(function* () {
        const db = yield* openChain;
        const { externalInvocationProgress, externalOperationOutbox } =
          serviceChainDbConfig.schema;
        db.insert(externalInvocationProgress)
          .values({
            serviceVersion: 2,
            lastEnqueueIndex: 1,
            acknowledgedEnqueueIndex: 0,
          })
          .run();
        const assignment =
          yield* serviceChainDbConfig.tables.externalOperationOutbox.encodeRow({
            serviceVersion: 2,
            enqueueIndex: 1,
            parentCommandId: 'cmd_lookup',
            operationIndex: 0,
            externalContractName: 'lookup',
            externalContractVersion: 1,
            payload: {},
            parentServiceIndex: 7,
          });
        db.insert(externalOperationOutbox).values(assignment).run();

        const unavailable = {
          step: 'executor-inspection-unavailable',
          executorRepoName: 'svr_system/reservations/2',
        };
        expect(yield* inspectWork(db, key, 2)).toEqual([
          {
            step: 'assignment-awaiting-enqueue-acknowledgement',
            parentCommandId: 'cmd_lookup',
            operationIndex: 0,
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
        expect(yield* inspectWork(db, key, 2)).toEqual([unavailable]);
      }),
  );

  const position = { serviceIndex: 7, operationIndex: 0 };
  const pending = {
    ...position,
    step: 'recorded-command-awaiting-destination-outcome',
  };

  it.effect.each([
    { serviceName: 'reservations', expected: [pending] },
    { serviceName: 'payments', expected: [] },
  ])(
    'checks reservations v2 ownership and continuation progress for a delivery to $serviceName v2',
    ({ serviceName, expected }) =>
      Effect.gen(function* () {
        const db = yield* openChain;
        const table = serviceChainDbConfig.schema.commandOperationOutbox;
        const row =
          yield* serviceChainDbConfig.tables.commandOperationOutbox.encodeRow({
            ...position,
            serviceVersion: 1,
            parentCommandId: 'cmd_order',
            continuation: { commandName: 'recordReservation', version: 1 },
            command: {
              type: 'service',
              command: {
                serviceName,
                serviceVersion: 2,
                commandName: 'reserve',
                contractVersion: 1,
                payload: '{}',
              },
              continuation: {
                ownerVersion: 1,
                declaration: { commandName: 'order', operationKey: 'reserve' },
              },
            },
            ...encodeSettlementColumns(null),
          });
        db.insert(table).values(row).run();
        expect(yield* inspectWork(db, key, 2)).toEqual(expected);
        expect(yield* inspectWork(db, key, 1)).toEqual([
          pending,
          {
            ...position,
            step: 'ordinary-continuation-awaiting-destination-outcome',
          },
        ]);
        db.update(table)
          .set(
            encodeSettlementColumns({
              _tag: 'Success',
              success: null,
              finalizedAt: new Date('2026-12-04T00:00:00.000Z'),
            }),
          )
          .run();
        expect(yield* inspectWork(db, key, 2)).toEqual([]);
        expect(yield* inspectWork(db, key, 1)).toEqual([
          { ...position, step: 'ordinary-continuation-awaiting-admission' },
        ]);
      }),
  );
});
