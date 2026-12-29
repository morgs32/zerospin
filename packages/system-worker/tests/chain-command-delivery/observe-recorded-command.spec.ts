import { expect, it } from '@effect/vitest';
import { emptyTelemetryBatch } from '@zerospin/logger';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import { beforeEach, describe, vi } from 'vitest';

import { admitRecordedCommandFromServiceChain } from '../../src/commandOperations/admitRecordedCommand.ts';

const admitFromServiceChain = vi.fn();
const executeCommand = vi.fn();
vi.mock('../../src/ServiceChain/ServiceChain.js', () => ({
  ServiceChain: {
    getRepo: () => Effect.succeed({ admitFromServiceChain, executeCommand }),
  },
}));
vi.mock('../../src/AggregateChain/AggregateChain.js', () => ({
  AggregateChain: {},
}));

const assignment = {
  acknowledgedSourceIndex: 7,
  acknowledgedOperationIndex: 2,
  destinationIndex: 9,
  id: 'cmd_reservations_child',
};
const delivery = {
  source: { systemId: 'shop', serviceName: 'checkout' },
  delivery: {
    sourceIndex: 7,
    operationIndex: 2,
    destinationOutcome: null,
    command: {
      type: 'service',
      command: {
        serviceName: 'reservations',
        serviceVersion: 1,

        commandName: 'reserve',
        contractVersion: 1,
        payload: '{}',
      },
    },
  },
} as const;

const success = (value: unknown) => ({
  result: { _tag: 'Success', success: value },
  telemetry: emptyTelemetryBatch(),
});

describe('Recorded Service command acknowledgements', () => {
  beforeEach(() => {
    executeCommand.mockReset();
    admitFromServiceChain.mockReset().mockResolvedValue(success(assignment));
  });

  it.effect.each([
    { field: 'source', changed: { acknowledgedSourceIndex: 8 } },
    { field: 'operation', changed: { acknowledgedOperationIndex: 3 } },
    { field: 'zero destination', changed: { destinationIndex: 0 } },
    { field: 'unsafe destination', changed: { destinationIndex: 2 ** 53 } },
  ])(
    'refuses a mismatched $field index before observing the outcome',
    ({ changed }) =>
      Effect.gen(function* () {
        admitFromServiceChain.mockResolvedValueOnce(
          success({ ...assignment, ...changed }),
        );
        const rejected = yield* Effect.exit(
          admitRecordedCommandFromServiceChain(delivery),
        );
        expect(Exit.findError(rejected)).toMatchObject({
          success: { code: 'command-delivery-position-invalid' },
        });
        expect(executeCommand).not.toHaveBeenCalled();
      }),
  );

  it.effect.each([
    {
      changed: { id: 'cmd_another' },
      code: 'command-delivery-result-conflict',
    },
    { changed: { serviceIndex: 10 }, code: 'command-delivery-result-conflict' },
    {
      changed: { serviceVersion: 2 },
      code: 'command-delivery-result-conflict',
    },
    {
      changed: { payload: '{"changed":true}' },
      code: 'command-delivery-result-conflict',
    },
    {
      changed: { operationIndex: 1 },
      code: 'command-delivery-result-conflict',
    },
    { changed: { outcome: null }, code: 'command-delivery-outcome-invalid' },
  ])(
    'refuses an inconsistent destination result with $code',
    ({ changed, code }) =>
      Effect.gen(function* () {
        executeCommand.mockResolvedValueOnce(
          success({
            id: assignment.id,
            serviceIndex: assignment.destinationIndex,
            ...delivery.delivery.command.command,
            kind: 'actor',
            origin: 'recorded',
            sourceIndex: delivery.delivery.sourceIndex,
            operationIndex: delivery.delivery.operationIndex,
            outcome: {
              result: { _tag: 'Success', success: null },
              finalizedAt: new Date(0),
            },
            ...changed,
          }),
        );
        const rejected = yield* Effect.exit(
          admitRecordedCommandFromServiceChain(delivery),
        );
        expect(Exit.findError(rejected)).toMatchObject({ success: { code } });
        expect(executeCommand).toHaveBeenCalledExactlyOnceWith({
          serviceIndex: 9,
        });
      }),
  );
});
