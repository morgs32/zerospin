import { expect, it } from '@effect/vitest';
import { prepareServiceReplaySource } from '@zerospin/system-worker/serviceReplayAdapter/prepareServiceReplaySource';
import * as Exit from 'effect/Exit';
import { describe } from 'vitest';

import { dispatcherV1 } from '../../../packages/system-worker/tests/chain-command-delivery/dispatcherV1.ts';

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
        origin: 'continuation',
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
    const { declaration, ...withoutDeclaration } = request.command;
    for (const [reason, command] of [
      ['missing declaration', withoutDeclaration],
      [
        'wrong operation key',
        {
          ...withoutDeclaration,
          declaration: { ...declaration, operationKey: 'reserve' },
        },
      ],
      [
        'different operation outside the extension',
        {
          ...withoutDeclaration,
          declaration: {
            commandName: 'dispatchWithContinuation',
            operationKey: 'reserve',
          },
        },
      ],
    ] as const) {
      const refused = prepareServiceReplaySource(dispatcherV1, {
        ...request,
        command,
      });
      expect(Exit.findError(refused), reason).toMatchObject({
        success: { code: 'command-continuation-unregistered' },
      });
    }
  });
});
