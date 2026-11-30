import type { ISeedProgram } from '@zerospin/core/systemApi/ISeedProgram';
import * as Effect from 'effect/Effect';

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
        contractName: 'setMembership',
        payload: { userId, member: true },
      });
      if (result.result._tag === 'Failure') {
        return yield* Effect.fail(result.result.failure);
      }
    }
    for (const assetId of ['sample.txt', 'sample.png']) {
      const result = yield* api.executeAggregateCommand(teamV1, {
        aggregateId: 'red',
        contractName: 'setFileReference',
        payload: { assetId, referenced: true },
      });
      if (result.result._tag === 'Failure') {
        return yield* Effect.fail(result.result.failure);
      }
    }
  });
