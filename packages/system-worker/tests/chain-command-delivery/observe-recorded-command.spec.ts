import { emptyTelemetryBatch } from '@zerospin/logger';
import * as Effect from 'effect/Effect';
import { expect, it, vi } from 'vitest';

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

it('requires the echoed source operation and the evaluated destination ID before settling its outcome', async () => {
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
  admitFromServiceChain.mockResolvedValueOnce({
    result: {
      _tag: 'Success',
      success: { ...assignment, acknowledgedOperationIndex: 3 },
    },
    telemetry: emptyTelemetryBatch(),
  });
  expect(
    await Effect.runPromise(
      Effect.flip(admitRecordedCommandFromServiceChain(delivery)),
    ),
  ).toMatchObject({ code: 'command-delivery-position-invalid' });
  expect(awaitEvaluatedCommand).not.toHaveBeenCalled();

  admitFromServiceChain.mockResolvedValueOnce({
    result: { _tag: 'Success', success: assignment },
    telemetry: emptyTelemetryBatch(),
  });
  awaitEvaluatedCommand.mockResolvedValueOnce({
    result: { _tag: 'Success', success: { id: 'cmd_another' } },
    telemetry: emptyTelemetryBatch(),
  });
  expect(
    await Effect.runPromise(
      Effect.flip(admitRecordedCommandFromServiceChain(delivery)),
    ),
  ).toMatchObject({ code: 'command-delivery-result-conflict' });
  expect(awaitEvaluatedCommand).toHaveBeenCalledExactlyOnceWith({
    serviceIndex: 9,
  });
});
