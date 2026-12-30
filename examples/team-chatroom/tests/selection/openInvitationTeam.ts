import { makeResourceDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import type { IAnyModels } from '@zerospin/core/models/types';
import { Effect } from 'effect';

/* oxlint-disable eslint/no-restricted-imports -- Seed the Team source with offers before subscribing Users. */
import { aggregateVersionRepoDbConfig } from '../../../../packages/system-worker/src/AggregateVersionRepo/aggregateVersionRepoDbConfig.ts';
import { teamInvitationV1 } from '../../src/zerospin/models/teamInvitationV1.ts';
import { teamV2 } from '../../src/zerospin/teamV2.ts';
/* oxlint-enable eslint/no-restricted-imports */

import { openSelectionStorage } from './openSelectionStorage.ts';

export function openInvitationTeam(
  userIds: readonly string[] = ['amy', 'bob', 'cyd'],
) {
  return Effect.gen(function* () {
    const models: IAnyModels = teamV2.models;
    const team = yield* openSelectionStorage(
      makeResourceDbConfig({
        models,
        otherTables: aggregateVersionRepoDbConfig.tables,
      }),
    );
    for (const userId of userIds) {
      team.db
        .insert(teamInvitationV1.drizzleSchema)
        .values(
          yield* teamInvitationV1.table.encodeRow({
            id: `inv_${userId}`,
            requestedByUserId: 'admin',
            targetUserId: userId,
            targetEmail: null,
            role: 'member',
            status: 'pending',
            expiresAt: Number.MAX_SAFE_INTEGER,
            respondedByUserId: null,
            responseActionId: null,
            createdAt: new Date(0),
            updatedAt: new Date(0),
          }),
        )
        .run();
    }
    return team;
  });
}
