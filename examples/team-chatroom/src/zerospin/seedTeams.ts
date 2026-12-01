import { openAsBlob } from 'node:fs';

import { prefixId } from '@zerospin/core/models/prefixId';
import type { ISeedProgram } from '@zerospin/core/systemApi/ISeedProgram';
import { localMediaLibraryStorage } from '@zerospin/media-library/local';
import * as Effect from 'effect/Effect';

import { messageV1 } from './models/messageV1.ts';
import { attachmentsV1 } from './modules/attachmentsV1.ts';
import { teamV1 } from './teamV1.ts';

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
      const result = yield* api.executeSystemAggregateCommand(teamV1, {
        aggregateId,
        contractName: 'addTeamMember',
        payload: { userId },
      });
      if (result.result._tag === 'Failure') {
        return yield* Effect.fail(result.result.failure);
      }
    }
    const attachments: { assetId: string }[] = [];
    for (const [name, type] of [
      ['sample.txt', 'text/plain'],
      ['sample.png', 'image/png'],
    ] as const) {
      const blob = yield* Effect.promise(() =>
        openAsBlob(new URL('../../public-file/' + name, import.meta.url)),
      );
      const assetId = yield* attachmentsV1.store({
        file: new File([blob], name, { type }),
        assetId: name,
      });
      attachments.push({ assetId });
    }
    const sent = yield* api.executeSystemAggregateCommand(teamV1, {
      aggregateId: 'red',
      contractName: 'sendMessage',
      payload: {
        messageId: prefixId(messageV1, 'welcome'),
        senderUserId: red,
        body: 'Here are the notes and image for our team.',
        attachments,
      },
    });
    if (sent.result._tag === 'Failure') {
      return yield* Effect.fail(sent.result.failure);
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
