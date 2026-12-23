import { expect, it } from '@effect/vitest';
import { emptyTelemetryBatch } from '@zerospin/logger';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import { beforeEach, describe, vi } from 'vitest';

import { admitRecordedCommandFromServiceChain } from '../../src/commandOperations/admitRecordedCommand.ts';

const admitFromServiceChain = vi.fn();
const awaitEvaluatedCommand = vi.fn();
vi.mock('../../src/ServiceChain/ServiceChain.js', () => ({
  ServiceChain: { getRepo: () => Effect.succeed({ admitFromServiceChain }) },
}));
vi.mock('../../src/AggregateChain/AggregateChain.js', () => ({
  AggregateChain: {},
}));
vi.mock('../../src/AggregateVersionRepo/getAggregateVersionRepo.js', () => ({
  getAggregateVersionRepo: vi.fn(),
}));
vi.mock('../../src/ServiceVersionRepo/getServiceVersionRepo.js', () => ({
  getServiceVersionRepo: () => Effect.succeed({ awaitEvaluatedCommand }),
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
        kind: 'system',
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
    awaitEvaluatedCommand.mockReset();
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
        expect(awaitEvaluatedCommand).not.toHaveBeenCalled();
      }),
  );

  it.effect.each([
    { id: 'cmd_another', code: 'command-delivery-result-conflict' },
    { id: assignment.id, code: 'command-delivery-outcome-invalid' },
  ])('refuses an inconsistent destination result with $code', ({ id, code }) =>
    Effect.gen(function* () {
      awaitEvaluatedCommand.mockResolvedValueOnce(
        success({ id, outcome: null }),
      );
      const rejected = yield* Effect.exit(
        admitRecordedCommandFromServiceChain(delivery),
      );
      expect(Exit.findError(rejected)).toMatchObject({ success: { code } });
      expect(awaitEvaluatedCommand).toHaveBeenCalledExactlyOnceWith({
        serviceIndex: 9,
      });
    }),
  );
});
