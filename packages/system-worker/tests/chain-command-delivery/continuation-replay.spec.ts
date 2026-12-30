import { expect, it } from '@effect/vitest';
import * as Exit from 'effect/Exit';
import { describe } from 'vitest';

import { prepareServiceReplaySource } from '../../src/serviceReplayAdapter/prepareServiceReplaySource.ts';

import { dispatcherV1 } from './dispatcherV1.ts';

describe('Service replay provenance', () => {
  it('requires the original operation key even when the destination and frozen input match', () => {
    const payload = JSON.stringify({
      payload: { reservationId: 'rsv_one', expiresAt: 10 },
      outcome: { _tag: 'AdmissionRefused' },
    });
    const request = {
      receivingActorVersion: null,
      receivingContractVersion: 1,
      command: {
        id: 'cmd_child',
        kind: 'continuation',
        origin: 'command',
        commandName: 'completeExtendedReservation',
        contractVersion: 1,
        serviceName: 'dispatcher',
        serviceVersion: 1,
        serviceIndex: 2,
        outcome: {
          _tag: 'Success',
          success: null,
          finalizedAt: new Date(1000),
        },
        sourceIndex: 1,
        operationIndex: 0,
        declaration: {
          commandName: 'dispatchWithContinuation',
          extension: true,
          operationKey: 'reserveWithOffset',
        },
        payload,
      },
    } as const;
    expect(prepareServiceReplaySource(dispatcherV1, request)).toMatchObject({
      _tag: 'Success',
      value: { _tag: 'Prepared', adaptedPayload: payload, actorClaims: null },
    });
    const wrongKey = prepareServiceReplaySource(dispatcherV1, {
      ...request,
      command: {
        ...request.command,
        declaration: {
          ...request.command.declaration,
          operationKey: 'reserve',
        },
      },
    });
    expect(Exit.findError(wrongKey)).toMatchObject({
      success: { code: 'command-continuation-unregistered' },
    });
    const wrongBinding = prepareServiceReplaySource(dispatcherV1, {
      ...request,
      command: {
        ...request.command,
        declaration: {
          commandName: 'dispatchWithContinuation',
          operationKey: 'reserve',
        },
      },
    });
    expect(Exit.findError(wrongBinding)).toMatchObject({
      success: { code: 'command-continuation-unregistered' },
    });
  });
});
