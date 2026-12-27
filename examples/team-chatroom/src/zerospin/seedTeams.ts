import { openAsBlob } from 'node:fs';

import { prefixId } from '@zerospin/core/models/prefixId';
import { localMediaLibraryStorage } from '@zerospin/media-library/local';
import type { ISeedProgram } from '@zerospin/sdk/server';
import * as Effect from 'effect/Effect';

import { messageV1 } from './models/messageV1.ts';
import { attachments as library } from './modules/attachments.ts';
import { teamV2 } from './teamV2.ts';
import { userV1 } from './userV1.ts';

export const seeds: ISeedProgram = api =>
  Effect.gen(function* () {
    const red = process.env.TEAM_RED_CLERK_USER_ID;
    const blue = process.env.TEAM_BLUE_CLERK_USER_ID;
    if (!red || !blue || red === blue) {
      throw new Error(
        'Set TEAM_RED_CLERK_USER_ID and TEAM_BLUE_CLERK_USER_ID to distinct Clerk users.',
      );
    }
    for (const [aggregateId, userId] of [
      ['red', red],
      ['blue', blue],
    ] as const) {
      const team = api.getAggregateApi(teamV2, aggregateId);
      const outcome = yield* team.actors.system().addTeamMember({ userId });
      if (outcome.result._tag === 'Failure') {
        return yield* Effect.fail(outcome.result.failure);
      }
      const admin = yield* team.actors.system().setTeamAdmin({
        userId,
        admin: true,
      });
      if (admin.result._tag === 'Failure') {
        return yield* Effect.fail(admin.result.failure);
      }
    }
    const user = api.getAggregateApi(userV1, red);
    const attachments: { assetId: string }[] = [];
    for (const [name, type] of [
      ['sample.txt', 'text/plain'],
      ['sample.png', 'image/png'],
    ] as const) {
      const blob = yield* Effect.promise(() =>
        openAsBlob(new URL('../../public-file/' + name, import.meta.url)),
      );
      const assetId = yield* library.storeOriginal(
        { userId: red, assetId: name },
        new File([blob], name, { type }),
      );
      const registration = yield* user.actors
        .system()
        .registerAsset({ assetId });
      if (registration.result._tag === 'Failure') {
        return yield* Effect.fail(registration.result.failure);
      }
      attachments.push({ assetId });
    }
    const team = api.getAggregateApi(teamV2, 'red');
    const messageId = prefixId(messageV1, 'welcome');
    const sent = yield* team.actors.system().sendMessage({
      messageId,
      senderUserId: red,
      body: 'Here are the notes and image for our team.',
      attachments,
    });
    if (sent.result._tag === 'Failure') {
      return yield* Effect.fail(sent.result.failure);
    }
    const result = yield* team.queries.welcomeAttachments({ messageId });
    if (result._tag === 'Failure') {
      throw new Error('Could not read welcome attachments');
    }
    for (const { assetId } of attachments) {
      if (
        !result.success.some(
          row => row.assetId === assetId && row.status === 'ready',
        )
      ) {
        throw new Error('Welcome attachment is not ready: ' + assetId);
      }
    }
  }).pipe(
    Effect.provide(
      localMediaLibraryStorage({
        bucketBinding: 'PUBLIC_FILES',
        bucketName: 'team-chatroom-public-files',
        persistTo: '.wrangler/public-files',
      }),
    ),
  );
