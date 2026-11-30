import * as sdk from '@zerospin/sdk/browser';
import * as Effect from 'effect/Effect';

import { fileReferenceV1 } from './fileReferenceV1.ts';

export const setFileReferenceV1 = sdk.makeAggregateContractRelease(
  sdk.defineAggregateContract('setFileReference'),
  {
    version: 1,
    payload: {
      assetId: sdk.primitives.text(),
      referenced: sdk.primitives.boolean(),
    },
    models: { fileReference: { model: fileReferenceV1, fields: ['assetId'] } },
    operations: {
      create: fileReferenceV1.operations.create,
      remove: fileReferenceV1.operations.delete,
    },
    program: Effect.fn('setFileReference')(function* ({
      db,
      payload,
      operations,
    }) {
      const resourceId = `tfr_${payload.assetId}` as const;
      const existing = yield* sdk.findFirst({
        db,
        model: db.models.fileReference,
        where: { id: { eq: resourceId } },
      });
      if (payload.referenced && !existing) {
        yield* operations.create({
          resourceId,
          attributes: { assetId: payload.assetId },
        });
      } else if (!payload.referenced && existing) {
        yield* operations.remove({ resourceId });
      }
    }),
  },
);
