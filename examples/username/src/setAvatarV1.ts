import * as sdk from '@zerospin/sdk/browser';
import * as Effect from 'effect/Effect';

import { asset } from './assets/asset';
import { avatarV1, avatarId } from './avatarV1';

export const setAvatarV1 = sdk.makeAggregateContractRelease(
  sdk.defineAggregateContract('setAvatar'),
  {
    version: 1,
    payload: { assetId: sdk.modelId({ model: asset }) },
    models: { avatar: { model: avatarV1, fields: ['assetId'] } },

    operations: {
      create: avatarV1.operations.create,
      update: avatarV1.operations.update,
    },
    program: Effect.fn('setAvatar.program')(function* ({
      db,

      payload,
      operations,
    }) {
      const avatar = yield* sdk.findFirst({
        db,
        model: db.models.avatar,
        where: { id: { eq: avatarId } },
      });
      if (avatar === undefined)
        return yield* operations.create({
          resourceId: avatarId,
          attributes: payload,
        });
      if (avatar.assetId === payload.assetId) return;
      yield* operations.update({
        resourceId: avatar.id,
        attributes: payload,
      });
    }),
  },
);
