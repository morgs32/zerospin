import { ServiceApiAddress } from '@zerospin/core/systemApi/IReleaseApiGatewayRpc';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { rpcMethod } from '../../makeRpcApi/makeRpcApi.js';
import { getServiceVersionRepo } from '../../ServiceVersionRepo/getServiceVersionRepo.js';
import { authenticateInstanceSecret } from '../authenticateInstanceSecret.js';
import { releaseApi } from '../ReleaseApi/ReleaseApi.js';

export const getServiceApi = rpcMethod({
  name: 'GatewayApi.getServiceApi',
  schema: Schema.Struct({
    ...ServiceApiAddress.fields,
    zerospinSecretKey: Schema.String,
  }),
  parseError: {
    code: 'release-api-address-invalid',
    prefix: 'Invalid Service API address',
  },
})(
  function* ({ zerospinSecretKey, ...address }) {
    const systemId = yield* authenticateInstanceSecret(zerospinSecretKey);
    const repo = yield* getServiceVersionRepo({
      key: { systemId, ...address },
    });
    return yield* Effect.promise(() => releaseApi(repo));
  },
  {
    onSuccess: api => api,
    onFailure: failure => {
      throw new Error(failure.message);
    },
  },
);
