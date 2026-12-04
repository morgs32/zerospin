import * as Schema from 'effect/Schema';

import { rpcMethod } from '../../makeRpcApi/makeRpcApi.js';
import { SystemApi } from '../../SystemApi/SystemApi.js';
import { SystemApiFailure } from '../../SystemApi/SystemApiFailure/SystemApiFailure.js';
import { authenticateInstanceSecret } from '../authenticateInstanceSecret.js';
import { GatewayRequest } from '../GatewayRequest.js';

/** Authenticate secret-key access before returning the System capability. */
export const getSystemApi = rpcMethod({
  name: 'GatewayApi.getSystemApi',
  schema: Schema.toType(Schema.Struct({ zerospinSecretKey: Schema.String })),
  parseError: {
    code: 'failed-to-decode-get-system-api-props',
    prefix: 'Failed to decode getSystemApi props',
  },
})(
  function* ({ zerospinSecretKey }) {
    const systemId = yield* authenticateInstanceSecret(zerospinSecretKey);
    const request = yield* GatewayRequest;
    return new SystemApi(systemId, request.signal);
  },
  {
    onSuccess: api => api,
    onFailure: failure => new SystemApiFailure(failure),
  },
);
