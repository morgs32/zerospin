import { prefixId } from '@zerospin/core/models/prefixId';
import type { ISeedProgram } from '@zerospin/core/systemApi/ISeedProgram';
import * as Effect from 'effect/Effect';

import { messageV1 } from './models/messageV1.ts';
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
      const result = yield* api.executeAggregateCommand(teamV1, {
        aggregateId,
        contractName: 'addTeamMember',
        payload: { userId },
      });
      if (result.result._tag === 'Failure') {
        return yield* Effect.fail(result.result.failure);
      }
    }
    const sent = yield* api.executeAggregateCommand(teamV1, {
      aggregateId: 'red',
      contractName: 'sendMessage',
      payload: {
        messageId: prefixId(messageV1, 'welcome'),
        senderUserId: red,
        body: 'Here are the notes and image for our team.',
        attachments: [{ assetId: 'sample.txt' }, { assetId: 'sample.png' }],
      },
    });
    if (sent.result._tag === 'Failure') {
      return yield* Effect.fail(sent.result.failure);
    }
  });
