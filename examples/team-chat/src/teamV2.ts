import { makeAggregateRelease } from '@zerospin/core/aggregate/make/makeAggregateRelease';
import { updateAggregateActorRelease } from '@zerospin/core/aggregateActor/updateAggregateActorRelease';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { sql } from 'drizzle-orm';

import { attachmentsV1 } from './attachmentsV1.ts';
import {
  messageV2,
  postAttachment,
  removeAttachment,
  sendMessageV2,
} from './messageV2.ts';
import { teamV1 } from './team.ts';

const db = makeQueryDbVersion({ models: { message: messageV2 } });
export const teamMemberV2 = updateAggregateActorRelease(
  teamV1.actors.teamMember,
  {
    version: 2,
    db,
    exposedModels: db.models,
    selections: {
      message: db.query.message.findMany({
        where: {
          OR: [
            { onlyMe: { eq: false } },
            { author: { eq: sql.placeholder('userId') } },
          ],
        },
      }),
    },
    http: {
      cacheControl: {
        '/messages/:messageId/attachments/:assetId': 'private, no-cache',
      },
      GET: {
        '/messages/:messageId/attachments/:assetId': async ({ db, params }) => {
          const message = await db.query.message.findFirst({
            where: { id: { eq: params.messageId! } },
          });
          const storedAssetId = message?.attachmentAssetIds.find(
            id => id === params.assetId,
          );
          return storedAssetId
            ? attachmentsV1.file(storedAssetId)
            : new Response(null, { status: 404 });
        },
      },
    },
    contracts: { removeAttachment, sendMessage: sendMessageV2 },
  },
);
export const teamV2 = makeAggregateRelease(teamV1.definition, {
  version: 2,
  rebuildFrom: teamV1,
  models: { message: messageV2 },
  actors: { teamMember: teamMemberV2 },
  system: { postAttachment },
});
