import { isSubscriptionActor } from '@zerospin/core/actor/isSubscriptionActor';
import type { IAnyAggregateRelease } from '@zerospin/core/aggregate/types';
import type { ITx } from '@zerospin/core/drizzle/types';
import { makeSelectedResourceDelta } from '@zerospin/core/models/reads/makeSelectedResourceDelta';
import { readEnrolledSelection } from '@zerospin/core/models/reads/readActorSelection';
import type { IAnyServiceRelease } from '@zerospin/core/service/types';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import { and, eq, exists, isNull } from 'drizzle-orm';
import * as Effect from 'effect/Effect';

import {
  countPendingSelectionCommits,
  selectionDbConfig,
} from './selectionStorage.js';

const { selections, pendingChanges, subscriptions } = selectionDbConfig.schema;

/** Read each enrolled graph once per phase, regardless of subscriber count.
 * Reevaluate after extensions even when only a related model was written.
 * Both phases run inside the command's synchronous materialization transaction. */
export const captureSelectionChanges = Effect.fn('captureSelectionChanges')(
  function* (props: {
    tx: ITx;
    release: IAnyAggregateRelease | IAnyServiceRelease;
    sourceIndex: number;
    backlogLimit?: number;
  }) {
    const { tx, release, sourceIndex, backlogLimit } = props;
    if (!Object.values(release.actors).some(isSubscriptionActor)) {
      return Effect.void;
    }
    // Once the last live interval is frozen, no future changes are owed.
    // A later enrollment reads the materialized rows in its fresh snapshot.
    const liveSubscribers = tx
      .select({ id: subscriptions.subscriberId })
      .from(subscriptions)
      .where(
        and(
          eq(subscriptions.selectionId, selections.selectionId),
          isNull(subscriptions.stopSourceIndex),
        ),
      );
    const graphs = yield* Effect.forEach(
      tx.select().from(selections).where(exists(liveSubscribers)).all(),
      selection => {
        const read = readEnrolledSelection({ db: tx, release, selection });
        return read.pipe(Effect.map(before => ({ selection, before, read })));
      },
    );
    return Effect.gen(function* () {
      let capacityChecked = false;
      for (const { selection, before, read } of graphs) {
        const changes = makeSelectedResourceDelta({
          before,
          after: yield* read,
        });
        if (!changes.upserted.length && !changes.deleted.length) continue;
        // All selections changed by this commit share one position. Count
        // it once until the last subscriber releases its final pending delta.
        if (backlogLimit !== undefined && !capacityChecked) {
          if (countPendingSelectionCommits(tx) >= backlogLimit) {
            return yield* makeZerospinError({
              code: 'selection-backlog-full',
              extra: { retryable: true },
            });
          }
          capacityChecked = true;
        }
        const { selectionId, tip } = selection;
        const row = yield* selectionDbConfig.tables.pendingChanges
          .encodeRow({
            selectionId,
            sourceIndex,
            previousSourceIndex: tip,
            changes,
          })
          .pipe(
            mapParseError({
              code: 'selection-change-encode-failed',
              prefix: 'Invalid Actor selection change',
            }),
          );
        tx.insert(pendingChanges).values(row).run();
        tx.update(selections)
          .set({ tip: sourceIndex })
          .where(eq(selections.selectionId, selectionId))
          .run();
      }
    });
  },
);
