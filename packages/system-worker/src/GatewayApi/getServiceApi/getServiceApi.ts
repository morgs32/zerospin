import { ServiceApiAddress } from '@zerospin/core/systemApi/IReleaseApiGatewayRpc';
import * as Schema from 'effect/Schema';

import { requireExecutableQueryRelease } from '../../getSystemSpec/getSystemSpec.js';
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
    const { apiMethods } = yield* requireExecutableQueryRelease({
      release: address,
    });
    const repo = yield* getServiceVersionRepo({
      key: { systemId, ...address },
    });
    return releaseApi(repo, apiMethods ?? []);
  },
  {
    onSuccess: api => api,
    onFailure: failure => {
      throw new Error(failure.message);
    },
  },
);
