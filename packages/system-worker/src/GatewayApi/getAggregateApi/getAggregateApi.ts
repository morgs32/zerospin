import { AggregateApiAddress } from '@zerospin/core/systemApi/IReleaseApiGatewayRpc';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { getAggregateVersionRepo } from '../../AggregateVersionRepo/getAggregateVersionRepo.js';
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
    const repo = yield* getAggregateVersionRepo({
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
