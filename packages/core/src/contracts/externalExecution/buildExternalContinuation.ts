import { makeZerospinError, mapParseError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import {
  executionContracts,
  type IExecutionDeclarations,
} from '../../declaration/assembleOwnerContracts.ts';
import { encodeContinuationPayload } from '../encodeContinuationPayload.ts';
import {
  ExternalOutcomeSchema,
  type IExternalOutcome,
} from '../ExternalOutcomeSchema.ts';

interface IExternalContinuationInput {
  readonly externalContractName: string;
  readonly externalContractVersion: number;
  readonly payload: typeof Schema.Json.Type;
  readonly externalOutcome: IExternalOutcome;
}

export const buildExternalContinuation = Effect.fn('buildExternalContinuation')(
  function* (
    release: IExecutionDeclarations,
    work: IExternalContinuationInput,
  ) {
    const contract = release.external[work.externalContractName];
    const external = contract?.external;
    if (
      contract === undefined ||
      external === undefined ||
      contract.version !== work.externalContractVersion
    ) {
      return yield* makeZerospinError(
        'external-operation-definition-unavailable',
      );
    }
    const continuation = external.continuation;
    if (continuation === undefined) return null;
    if (
      continuation.continues !== external.definition ||
      executionContracts(release)[continuation.commandName] !== continuation
    ) {
      return yield* makeZerospinError('external-continuation-unregistered');
    }
    const outcome = yield* Schema.encodeUnknownEffect(ExternalOutcomeSchema)(
      work.externalOutcome,
      {
        onExcessProperty: 'error',
      },
    ).pipe(
      mapParseError({
        code: 'external-continuation-response-invalid',
        prefix: 'Invalid retained external outcome',
      }),
    );
    return yield* encodeContinuationPayload({
      contract: continuation,
      payload: work.payload,
      outcome,
    });
  },
);
