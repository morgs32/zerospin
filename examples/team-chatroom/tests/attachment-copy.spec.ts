import { describe, expect, it } from '@effect/vitest';
import { decodeAndAdaptPayload } from '@zerospin/core/contracts/decodeAndAdaptPayload/decodeAndAdaptPayload';
import { buildExternalContinuation } from '@zerospin/core/contracts/externalExecution/buildExternalContinuation';
import * as Effect from 'effect/Effect';

import { openTestDb } from '../../../tests/support/openTestDb.ts';
import { finishAttachmentV1 } from '../src/zerospin/contracts/finishAttachmentV1.ts';
import { teamV1 } from '../src/zerospin/teamV1.ts';

describe('Team attachment copies', () => {
  const payload = {
    attachmentId: 'mat_msg_one-0',
    userId: 'alice',
    assetId: 'photo.jpg',
  };
  const recordedAt = new Date(0);
  it.effect.each([
    {
      name: 'a ready copy',
      outcome: { _tag: 'Success', success: 'ready', recordedAt },
      status: 'ready',
    },
    {
      name: 'a refused copy',
      outcome: { _tag: 'Success', success: 'failed', recordedAt },
      status: 'failed',
    },
    {
      name: 'a request failure',
      outcome: {
        _tag: 'Failure',
        failure: {
          _tag: 'ExternalRequestFailure',
          code: 'external-request-failed',
          message: 'Copy interrupted',
        },
        recordedAt,
      },
      status: 'failed',
    },
  ] as const)(
    'records only the attachment status for $name',
    ({ outcome, status }) =>
      Effect.gen(function* () {
        const encodedContinuation = yield* buildExternalContinuation(teamV1, {
          externalContractName: 'copyAttachment',
          externalContractVersion: 1,
          payload,
          externalOutcome: outcome,
        });
        if (!encodedContinuation)
          expect.fail('Expected an attachment continuation');
        expect(encodedContinuation).toMatchObject({
          commandName: 'finishAttachment',
          contractVersion: 1,
        });
        const frozen = yield* decodeAndAdaptPayload(finishAttachmentV1, {
          command: encodedContinuation,
        });
        expect(frozen).toEqual({ payload, outcome });
        const { readDb } = yield* openTestDb(teamV1.models);
        const { operations } = yield* finishAttachmentV1.evaluate({
          command: {
            aggregateName: 'team',
            aggregateVersion: 1,
            aggregateId: 'red',
            id: 'cmd_finish',
            kind: 'continuation',
            origin: 'external',
            sourceIndex: 1,
            operationIndex: 2,
            commandName: encodedContinuation.commandName,
            contractVersion: encodedContinuation.contractVersion,
            payload: frozen,
          },
          db: readDb,
        });
        expect(operations).toMatchObject([
          {
            operationName: 'update',
            model: teamV1.models.messageAttachment,
            resourceId: payload.attachmentId,
            body: { attributes: { status } },
          },
        ]);
      }),
  );
});
