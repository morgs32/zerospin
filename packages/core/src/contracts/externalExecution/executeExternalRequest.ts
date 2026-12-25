import * as Cause from 'effect/Cause';
import * as Clock from 'effect/Clock';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';

import type { IExternalContractDefinition } from '../externalContract.ts';
import type { IExternalOutcome } from '../ExternalOutcomeSchema.ts';
import {
  bindServiceApiReads,
  type IServiceApiRead,
} from '../serviceApiDependencies.ts';

import { encodeExternalResponse } from './encodeExternalResponse.ts';

/** Observe the encoded provider response or a request failure. An interrupted invocation can recover. */
export const executeExternalRequest = Effect.fn('executeExternalRequest')(
  function* <SERVICES>(props: {
    external: IExternalContractDefinition<SERVICES>;
    address: { aggregateId: string } | { serviceName: string };
    payload: unknown;
    readServiceApi: IServiceApiRead;
  }) {
    const { address, external, payload } = props;
    const request = yield* Effect.suspend(() => {
      const input = {
        payload,
        serviceApis: bindServiceApiReads(
          external.serviceApis ?? {},
          props.readServiceApi,
        ),
      };
      const requestInput =
        'aggregateId' in address
          ? { ...input, aggregateId: address.aggregateId }
          : input;
      return external.request(requestInput);
    }).pipe(
      Effect.flatMap(response =>
        encodeExternalResponse(external.response, response),
      ),
      Effect.exit,
    );
    if (Exit.isFailure(request) && Cause.hasInterrupts(request.cause)) {
      return yield* Effect.failCause(request.cause);
    }
    const recordedAt = new Date(yield* Clock.currentTimeMillis);
    const outcome: IExternalOutcome = Exit.isSuccess(request)
      ? { _tag: 'Success', success: request.value, recordedAt }
      : {
          _tag: 'Failure',
          failure: {
            _tag: 'ExternalRequestFailure',
            code: 'external-request-failed',
            message: 'External request ended without a usable response',
          },
          recordedAt,
        };
    return outcome;
  },
);
