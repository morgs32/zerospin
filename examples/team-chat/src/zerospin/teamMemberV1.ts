import { makeAggregateActorRelease } from '@zerospin/core/aggregateActor/make/makeAggregateActorRelease/makeAggregateActorRelease';
import { findFirst } from '@zerospin/core/contracts/findFirst';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { attachmentsV1 } from './attachmentsV1.ts';
import { fileReferenceV1 } from './fileReferenceV1.ts';
import { membershipV1 } from './membershipV1.ts';
import { verifyClerkSession } from './verifyClerkSession.ts';

const privateHeaders = { 'Cache-Control': 'private, no-store' };

export const teamMemberV1 = makeAggregateActorRelease(
  { name: 'teamMember' },
  {
    version: 1,
    db: makeQueryDbVersion({
      models: { membership: membershipV1, fileReference: fileReferenceV1 },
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
        '/files/:assetId': async ({ params, request, db }) => {
          const userId = await verifyClerkSession(request);
          if (!userId) {
            return new Response(null, { status: 401, headers: privateHeaders });
          }

          const member = Effect.runSync(
            findFirst({
              db,
              model: db.models.membership,
              where: { userId: { eq: userId } },
            }),
          );
          if (!member) {
            return new Response(null, { status: 404, headers: privateHeaders });
          }
          const reference = Effect.runSync(
            findFirst({
              db,
              model: db.models.fileReference,
              where: { assetId: { eq: params.assetId } },
            }),
          );
          if (!reference) {
            return new Response(null, { status: 404, headers: privateHeaders });
          }
          return attachmentsV1.file(reference.assetId);
        },
      },
    },
  },
);
