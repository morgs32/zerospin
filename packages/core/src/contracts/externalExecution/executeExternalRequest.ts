import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';

import { runAuthoredCallback } from '../../execution/runAuthoredCallback.ts';
import type { IExternalContractDefinition } from '../externalContract.ts';
import {
  bindServiceApiReads,
  type IServiceApiRead,
} from '../serviceApiDependencies.ts';

import { encodeExternalResponse } from './encodeExternalResponse.ts';

/** Execute the authored request within its timeout and encode a usable response. */
export const executeExternalRequest = Effect.fn('executeExternalRequest')(
  function* <SERVICES>(props: {
    external: IExternalContractDefinition<SERVICES>;
    payload: unknown;
    deadline?: number;
    readServiceApi: IServiceApiRead;
  }) {
    const { external, payload } = props;
    const remaining =
      props.deadline === undefined
        ? external.timeoutMs
        : props.deadline - Date.now();
    if (remaining <= 0) {
      return yield* makeZerospinError('external-attempt-expired');
    }
    const response = yield* runAuthoredCallback({
      program: Effect.suspend(() =>
        external.request({
          payload,
          serviceApis: bindServiceApiReads(
            external.serviceApis ?? {},
            props.readServiceApi,
          ),
        }),
      ),
      code: 'external-request-failed',
    }).pipe(
      // Timeout interrupts and awaits request finalizers before outcome recording.
      Effect.timeout(remaining),
    );
    return yield* encodeExternalResponse(external.response, response);
  },
);
