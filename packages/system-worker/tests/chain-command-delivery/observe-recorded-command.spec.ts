import { expect, it } from '@effect/vitest';
import { encodeError, makeZerospinError } from '@zerospin/error';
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

const refusal = {
  _tag: 'AdmissionRefused',
  destination: { systemId: 'shop', serviceName: 'reservations' },
  source: '["shop","checkout"]',
  position: { sourceIndex: 7, operationIndex: 2 },
  command: delivery.delivery.command.command,
  diagnostic: 'command-admission-grant-invalid',
};

describe('Recorded Service command acknowledgements', () => {
  beforeEach(() => {
    awaitEvaluatedCommand.mockReset();
    admitFromServiceChain.mockReset().mockResolvedValue(success(assignment));
  });

  it.effect.each([
    {
      field: 'destination',
      changed: { destination: { ...refusal.destination, systemId: 'other' } },
    },
    { field: 'producer', changed: { source: '["shop","cart","cart_1"]' } },
    {
      field: 'source index',
      changed: { position: { ...refusal.position, sourceIndex: 6 } },
    },
    {
      field: 'position',
      changed: { position: { ...refusal.position, operationIndex: 1 } },
    },
    {
      field: 'release',
      changed: { command: { ...refusal.command, serviceVersion: 2 } },
    },
    {
      field: 'contract',
      changed: { command: { ...refusal.command, commandName: 'cancel' } },
    },
    {
      field: 'contract version',
      changed: { command: { ...refusal.command, contractVersion: 2 } },
    },
    {
      field: 'payload',
      changed: { command: { ...refusal.command, payload: '{} ' } },
    },
    { field: 'missing command', changed: { command: undefined } },
    { field: 'assignment', changed: { id: assignment.id } },
    {
      field: 'diagnostic',
      changed: { diagnostic: 'recorded-command-position-stale' },
    },
  ])('keeps a refusal with a mismatched $field pending', ({ changed }) =>
    Effect.gen(function* () {
      admitFromServiceChain.mockResolvedValueOnce(
        success({ ...refusal, ...changed }),
      );
      const failed = yield* Effect.exit(
        admitRecordedCommandFromServiceChain(delivery),
      );
      expect(Exit.findError(failed)).toMatchObject({
        success: { code: 'command-delivery-admission-invalid' },
      });
      expect(awaitEvaluatedCommand).not.toHaveBeenCalled();
    }),
  );

  it.effect('consumes only a matching pre-admission decision', () =>
    Effect.gen(function* () {
      admitFromServiceChain.mockResolvedValueOnce(success(refusal));
      expect(
        yield* admitRecordedCommandFromServiceChain(delivery),
      ).toMatchObject({
        admissionFailure: { code: 'command-admission-grant-invalid' },
      });
      expect(awaitEvaluatedCommand).not.toHaveBeenCalled();
    }),
  );

  it.effect.each([
    'recorded-command-position-stale',
    'service-recorded-command-conflict',
    'command-admission-grant-invalid',
    'command-admission-release-unavailable',
  ])('leaves a bare RPC failure retryable for %s', code =>
    Effect.gen(function* () {
      admitFromServiceChain.mockResolvedValueOnce({
        result: {
          _tag: 'Failure',
          failure: yield* encodeError(makeZerospinError(code)),
        },
        telemetry: emptyTelemetryBatch(),
      });
      const failed = yield* Effect.exit(
        admitRecordedCommandFromServiceChain(delivery),
      );
      expect(Exit.findError(failed)).toMatchObject({ success: { code } });
      expect(awaitEvaluatedCommand).not.toHaveBeenCalled();
    }),
  );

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
