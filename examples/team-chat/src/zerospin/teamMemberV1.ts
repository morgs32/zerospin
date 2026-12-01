import { makeAggregateActorRelease } from '@zerospin/core/aggregateActor/make/makeAggregateActorRelease/makeAggregateActorRelease';
import { findFirst } from '@zerospin/core/contracts/findFirst';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { prefixId } from '@zerospin/core/models/prefixId';
import { mediaLibraryStorage } from '@zerospin/media-library/server';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { membershipV1 } from './models/membershipV1.ts';
import { messageAttachmentV1 } from './models/messageAttachmentV1.ts';
import { messageV1 } from './models/messageV1.ts';
import { attachmentsV1 } from './modules/attachmentsV1.ts';
import { verifyClerkSession } from './verifyClerkSession.ts';

const privateHeaders = { 'Cache-Control': 'private, no-store' };

export const teamMemberV1 = makeAggregateActorRelease(
  { name: 'teamMember' },
  {
    version: 1,
    db: makeQueryDbVersion({
      models: {
        membership: membershipV1,
        message: messageV1,
        messageAttachment: messageAttachmentV1,
      },
    }),
    exposedModels: {},
    selections: {},
    contracts: {},
    authentication: {
      credentialsSchema: Schema.Never,
      authenticate: () => Effect.die('This Actor has no connected sessions'),
    },
    http: {
      GET: {
        '/files/:assetId': async ({ params, request, db, env }) => {
          const userId = await verifyClerkSession(request);
          if (!userId) {
            return new Response(null, { status: 401, headers: privateHeaders });
          }

          const member = Effect.runSync(
            findFirst({
              db,
              model: db.models.membership,
              where: { id: { eq: prefixId(membershipV1, userId) } },
            }),
          );
          if (!member) {
            return new Response(null, { status: 404, headers: privateHeaders });
          }
          const attachment = Effect.runSync(
            findFirst({
              db,
              model: db.models.messageAttachment,
              where: { assetId: { eq: params.assetId } },
            }),
          );
          if (!attachment) {
            return new Response(null, { status: 404, headers: privateHeaders });
          }
          return Effect.runPromise(
            attachmentsV1
              .file(attachment.assetId)
              .pipe(Effect.provide(mediaLibraryStorage(env))),
          );
        },
      },
    },
  },
);
