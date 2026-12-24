import {
  defineAggregateContract,
  makeAggregateContractRelease,
  prefixId,
  primitives,
} from '@zerospin/sdk/browser';
import * as Effect from 'effect/Effect';

import { assetV1 } from '../models/assetV1.ts';

export const registerAssetV1 = makeAggregateContractRelease(
  defineAggregateContract('registerAsset'),
  {
    version: 1,
    payload: { assetId: primitives.text() },
    models: { asset: { model: assetV1, fields: ['assetId'] } },
    operations: { add: assetV1.operations.create },
    program: Effect.fn('registerAsset')(function* ({
      db,
      payload,
      operations,
    }) {
      const resourceId = prefixId(assetV1, 'file-' + payload.assetId);
      if (
        !(yield* db.findFirst(assetV1, {
          where: { id: { eq: resourceId } },
        }))
      ) {
        yield* operations.add({ resourceId, attributes: payload });
      }
    }),
  },
);
