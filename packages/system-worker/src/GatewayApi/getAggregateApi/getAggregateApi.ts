import { AggregateApiAddress } from '@zerospin/core/systemApi/IReleaseApiGatewayRpc';
import * as Schema from 'effect/Schema';

import { getAggregateVersionRepo } from '../../AggregateVersionRepo/getAggregateVersionRepo.js';
import { requireExecutableQueryRelease } from '../../getSystemSpec/getSystemSpec.js';
import { rpcMethod } from '../../makeRpcApi/makeRpcApi.js';
import { authenticateInstanceSecret } from '../authenticateInstanceSecret.js';
import { releaseApi } from '../ReleaseApi/ReleaseApi.js';

export const getAggregateApi = rpcMethod({
  name: 'GatewayApi.getAggregateApi',
  schema: Schema.Struct({
    ...AggregateApiAddress.fields,
    zerospinSecretKey: Schema.String,
  }),
  parseError: {
    code: 'release-api-address-invalid',
    prefix: 'Invalid Aggregate API address',
  },
})(
  function* ({ zerospinSecretKey, ...address }) {
    const systemId = yield* authenticateInstanceSecret(zerospinSecretKey);
    const { aggregateId, ...release } = address;
    const { apiMethods } = yield* requireExecutableQueryRelease({
      release,
      aggregateId,
    });
    const repo = yield* getAggregateVersionRepo({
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
