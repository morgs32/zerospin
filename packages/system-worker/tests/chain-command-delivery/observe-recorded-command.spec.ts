import { expect, it } from '@effect/vitest';
import { encodeError, makeZerospinError } from '@zerospin/error';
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
  AggregateChain: {
    getRepo: () => Effect.succeed({ admitFromServiceChain, executeCommand }),
  },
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
    executeCommand.mockReset();
    admitFromServiceChain.mockReset().mockResolvedValue(success(assignment));
  });

  it.effect.each([
    {
      field: 'destination system ID',
      changed: { destination: { ...refusal.destination, systemId: 'other' } },
    },
    {
      field: 'destination Service',
      changed: {
        destination: { ...refusal.destination, serviceName: 'other' },
      },
    },
    { field: 'producer', changed: { source: '["shop","cart","cart_1"]' } },
    {
      field: 'source index',
      changed: { position: { ...refusal.position, sourceIndex: 6 } },
    },
    {
      field: 'operation index',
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
      expect(executeCommand).not.toHaveBeenCalled();
    }),
  );

  it.effect('keeps contradictory success and failure branches pending', () =>
    Effect.gen(function* () {
      const failure = yield* encodeError(
        makeZerospinError('recorded-command-position-stale'),
      );
      admitFromServiceChain.mockResolvedValueOnce({
        result: { _tag: 'Success', success: refusal, failure },
        telemetry: emptyTelemetryBatch(),
      });
      const failed = yield* Effect.exit(
        admitRecordedCommandFromServiceChain(delivery),
      );
      expect(Exit.findError(failed)).toMatchObject({
        success: { code: 'command-delivery-admission-invalid' },
      });
      expect(executeCommand).not.toHaveBeenCalled();
    }),
  );

  it.effect.each([{ aggregateName: 'other' }, { aggregateId: 'acc_other' }])(
    'keeps a mismatched Aggregate destination refusal pending for %o',
    changed =>
      Effect.gen(function* () {
        const destination = {
          systemId: 'shop',
          aggregateName: 'account',
          aggregateId: 'acc_one',
        };
        const command = {
          aggregateName: destination.aggregateName,
          aggregateId: destination.aggregateId,
          aggregateVersion: 1,
          commandName: 'reserve',
          contractVersion: 1,
          payload: '{}',
        };
        admitFromServiceChain.mockResolvedValueOnce(
          success({
            ...refusal,
            destination: { ...destination, ...changed },
            command,
          }),
        );
        const failed = yield* Effect.exit(
          admitRecordedCommandFromServiceChain({
            ...delivery,
            delivery: {
              ...delivery.delivery,
              command: { type: 'aggregate', command },
            },
          }),
        );
        expect(Exit.findError(failed)).toMatchObject({
          success: { code: 'command-delivery-admission-invalid' },
        });
        expect(executeCommand).not.toHaveBeenCalled();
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
      expect(executeCommand).not.toHaveBeenCalled();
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
      expect(executeCommand).not.toHaveBeenCalled();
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
        expect(executeCommand).not.toHaveBeenCalled();
      }),
  );

  it.effect.each([
    {
      changed: { serviceName: 'other' },
      code: 'command-delivery-result-conflict',
    },
    {
      changed: { commandName: 'cancel' },
      code: 'command-delivery-result-conflict',
    },
    {
      changed: { contractVersion: 2 },
      code: 'command-delivery-result-conflict',
    },
    { changed: { kind: 'external' }, code: 'command-delivery-outcome-invalid' },
    {
      changed: { origin: 'session' },
      code: 'command-delivery-outcome-invalid',
    },
    {
      changed: { source: '["shop","other"]' },
      code: 'command-delivery-result-conflict',
    },
    { changed: { sourceIndex: 8 }, code: 'command-delivery-result-conflict' },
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
    {
      changed: { actorAccess: { _tag: 'Authorized', access: {} } },
      code: 'command-delivery-outcome-invalid',
    },
    { changed: { outcome: null }, code: 'command-delivery-outcome-invalid' },
    { changed: { operations: null }, code: 'command-delivery-outcome-invalid' },
  ])(
    'leaves a conflicting Service result unsettled for $changed',
    ({ changed, code }) =>
      Effect.gen(function* () {
        executeCommand.mockResolvedValueOnce(
          success({
            id: assignment.id,
            serviceIndex: assignment.destinationIndex,
            ...delivery.delivery.command.command,
            kind: 'actor',
            origin: 'recorded',
            actorName: 'system',
            actorVersion: 1,
            operations: [],
            dispositionChainHash: '0'.repeat(64),
            source: '["shop","checkout"]',
            sourceIndex: delivery.delivery.sourceIndex,
            operationIndex: delivery.delivery.operationIndex,
            outcome: {
              _tag: 'Success',
              success: null,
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

  it.effect('keeps an empty destination reply pending', () =>
    Effect.gen(function* () {
      executeCommand.mockResolvedValueOnce(success(null));
      const rejected = yield* Effect.exit(
        admitRecordedCommandFromServiceChain(delivery),
      );
      expect(Exit.findError(rejected)).toMatchObject({
        success: { code: 'command-delivery-outcome-invalid' },
      });
    }),
  );

  it.effect.each([
    { actorAccess: { _tag: 'Authorized', access: {} } },
    { aggregateId: 'acc_wrong' },
    { aggregateName: 'other' },
    { aggregateVersion: 2 },
    { aggregateIndex: 10 },
    { id: 'cmd_another' },
    { source: '["shop","other"]' },
  ])('leaves a conflicting Aggregate result unsettled for %o', changed =>
    Effect.gen(function* () {
      const recorded = {
        type: 'aggregate',
        command: {
          aggregateId: 'acc_one',
          aggregateName: 'account',
          aggregateVersion: 1,
          commandName: 'reserve',
          contractVersion: 1,
          payload: '{}',
        },
      } as const;
      executeCommand.mockResolvedValueOnce(
        success({
          id: assignment.id,
          aggregateIndex: assignment.destinationIndex,
          ...recorded.command,
          kind: 'actor',
          origin: 'recorded',
          actorName: 'system',
          actorVersion: 1,
          operations: [],
          dispositionChainHash: '0'.repeat(64),
          source: '["shop","checkout"]',
          sourceIndex: delivery.delivery.sourceIndex,
          operationIndex: delivery.delivery.operationIndex,
          outcome: { _tag: 'Success', success: null, finalizedAt: new Date(0) },
          ...changed,
        }),
      );
      const rejected = yield* Effect.exit(
        admitRecordedCommandFromServiceChain({
          ...delivery,
          delivery: { ...delivery.delivery, command: recorded },
        }),
      );
      expect(Exit.findError(rejected)).toMatchObject({
        success: {
          code:
            'actorAccess' in changed
              ? 'command-delivery-outcome-invalid'
              : 'command-delivery-result-conflict',
        },
      });
      expect(executeCommand).toHaveBeenCalledExactlyOnceWith({
        aggregateIndex: 9,
      });
    }),
  );
});
