import { makeExternalContract } from '@zerospin/core/contracts/make/makeExternalContract';
import type { IInferCommandPayload } from '@zerospin/core/models/types';
import { makeZerospinError } from '@zerospin/error';
import { mediaLibraryStorage } from '@zerospin/media-library/server';
import * as Effect from 'effect/Effect';
import * as Schedule from 'effect/Schedule';

import { attachments } from '../modules/attachments.ts';
import { userV1 } from '../userV1.ts';

import { copyAttachmentDefinitionV1 } from './copyAttachmentDefinitionV1.ts';
import { finishAttachmentV1 } from './finishAttachmentV1.ts';

export const copyAttachmentV1 = makeExternalContract({
  definition: copyAttachmentDefinitionV1,
  request: Effect.fn('copyAttachment')(function* (props: {
    aggregateId: string;
    payload: IInferCommandPayload<typeof copyAttachmentDefinitionV1.payload>;
  }) {
    const { aggregateId, payload } = props;
    const { env } = yield* Effect.promise(() => import('cloudflare:workers'));
    return yield* attachments
      .copyToTeam(
        { userId: payload.userId, assetId: payload.assetId },
        { teamId: aggregateId, attachmentId: payload.attachmentId },
        async () => {
          const { result } = await env.INSTANCE_ROUTER.readAggregateApi(
            {
              aggregateName: userV1.name,
              aggregateVersion: userV1.version,
              aggregateId: payload.userId,
            },
            'ownsOriginal',
            {
              assetId: payload.assetId,
            },
          );
          if (result._tag === 'Failure') {
            throw new Error('Could not read User original ownership');
          }
          if (typeof result.success !== 'boolean') {
            throw new Error('Invalid User ownership result');
          }
          return result.success;
        },
      )
      .pipe(
        Effect.provide(mediaLibraryStorage(env)),
        Effect.mapError(() => makeZerospinError('team-copy-unobserved')),
        Effect.retry(Schedule.spaced('5 seconds')),
      );
  }),
  onSuccess: {
    contract: finishAttachmentV1,
    payload: ({ payload, response }) => ({
      attachmentId: payload.attachmentId,
      ready: response === 'ready',
    }),
  },
  onFailure: {
    contract: finishAttachmentV1,
    payload: ({ payload }) => ({
      attachmentId: payload.attachmentId,
      ready: false,
    }),
  },
});
