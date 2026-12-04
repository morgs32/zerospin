import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';

import { runAuthoredCallback } from '../../execution/runAuthoredCallback.ts';
import type { IExternalContractDefinition } from '../externalContract.ts';
import {
  bindServiceApiReads,
  type IServiceApiRead,
} from '../serviceApiDependencies.ts';

import { encodeExternalResponse } from './encodeExternalResponse.ts';

/** Execute the authored request and encode a usable response. */
export const executeExternalRequest = Effect.fn('executeExternalRequest')(
  function* <SERVICES>(props: {
    external: IExternalContractDefinition<SERVICES>;
    payload: unknown;
    deadline?: number;
    readServiceApi: IServiceApiRead;
  }) {
    const { external, payload } = props;
    const remaining =
      props.deadline === undefined ? undefined : props.deadline - Date.now();
    if (remaining !== undefined && remaining <= 0)
      return yield* makeZerospinError('external-attempt-expired');
    const request = runAuthoredCallback({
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
    });
    const response = yield* remaining === undefined
      ? request
      : Effect.timeout(request, remaining);
    return yield* encodeExternalResponse(external.response, response);
  },
);
