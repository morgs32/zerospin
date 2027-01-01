import { makeZerospinError, mapParseError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { matchesAggregateCheckpointView } from '../aggregateSession/aggregateCheckpointView.ts';
import {
  AggregatePushResolutionSchema,
  type IAggregatePushResolution,
} from '../aggregateSession/AggregatePushResolutionSchema.ts';
import {
  AggregateCheckpointViewSchema,
  AggregateResourcePageSchema,
  AggregateResourceRangeSchema,
  type IAggregateCheckpoint,
  type IAggregateResourceCursor,
  type IAggregateResourcePage,
  type IAggregateResourceRequest,
  type ResourceChangeKeySchema,
} from '../aggregateSession/AggregateResourceChangesSchema.ts';
import type { IActorDelta } from '../aggregateSession/types.ts';
import { ResourceEnvelopeJsonCodec } from '../models/ResourceEnvelopeJsonCodec.ts';
import type { IEncodedResourceShape, IRef } from '../models/types.ts';

import type { IAggregateNodeDefinition } from './types.ts';

export type IAggregateAttachment = IAggregateNodeDefinition & {
  nodeId: string;
  assertCurrent(): void;
  readResourceChanges(
    request: IAggregateResourceRequest,
  ): Promise<IAggregateResourcePage>;
  readPushResolutions(request: {
    afterPushIndex: number;
    through: number;
  }): Promise<{
    through: number;
    hasMore: boolean;
    resolutions: readonly IAggregatePushResolution[];
  }>;
};

export interface IConfirmedBase {
  checkpoint: IAggregateCheckpoint | null;
  view: string | null;
  outcomeIndex: number;
  needsSnapshot: boolean;
  damagedCheckpoint?: {
    aggregateIndex: number | null;
    dispositionChainHash: string | null;
  };
}

export interface IConfirmedChanges {
  checkpoint: IAggregateCheckpoint;
  view: string;
  replace: boolean;
  delta: IActorDelta;
  resolutions: readonly IAggregatePushResolution[];
}

type IKey = typeof ResourceChangeKeySchema.Type;
function follows(previous: IKey, row: IKey) {
  return (
    row.lastIndex > previous.lastIndex ||
    (row.lastIndex === previous.lastIndex &&
      (row.modelName > previous.modelName ||
        (row.modelName === previous.modelName &&
          row.resourceId > previous.resourceId)))
  );
}

const strict = { onExcessProperty: 'error' } as const;
const PushPage = Schema.Struct({
  through: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  hasMore: Schema.Boolean,
  resolutions: Schema.Array(Schema.toType(AggregatePushResolutionSchema)),
});
const LiveRange = Schema.Struct({
  range: Schema.toType(AggregateResourceRangeSchema),
  view: AggregateCheckpointViewSchema,
  resolutions: Schema.Array(Schema.toType(AggregatePushResolutionSchema)),
});
export type ILiveAggregateRange = typeof LiveRange.Type;

/** A net delta has no safe suffix. A gap or overlap requires a new read from the installed checkpoint. */
export function confirmLiveRange(
  base: IConfirmedBase,
  frame: ILiveAggregateRange,
): {
  liveRangeEndpoints: readonly IAggregateCheckpoint[];
  changes?: IConfirmedChanges;
  discardedResolutions?: readonly IAggregatePushResolution[];
} {
  const { range, view, resolutions } = Schema.decodeUnknownEffect(LiveRange)(
    frame,
    strict,
  ).pipe(
    mapParseError({
      code: 'node-resource-range-invalid',
      prefix: 'Invalid Aggregate range',
    }),
    Effect.runSync,
  );
  const { from, through, delta } = range;
  const liveRangeEndpoints = [from, through];
  const installed = base.checkpoint;
  if (
    from.aggregateIndex >= through.aggregateIndex ||
    (installed &&
      liveRangeEndpoints.some(
        endpoint =>
          endpoint.aggregateIndex === installed.aggregateIndex &&
          endpoint.dispositionChainHash !== installed.dispositionChainHash,
      ))
  ) {
    throw makeZerospinError('node-execution-checkpoint-invalid');
  }
  if (
    !matchesAggregateCheckpointView(
      view,
      through,
      base.needsSnapshot ? undefined : (base.view ?? undefined),
    )
  ) {
    throw makeZerospinError('node-resource-view-mismatch');
  }
  if (
    resolutions.some(
      (resolution, index) =>
        (index > 0 &&
          (resolution.pushIndex !== resolutions[index - 1]!.pushIndex + 1 ||
            resolution.aggregateIndex <=
              resolutions[index - 1]!.aggregateIndex)) ||
        resolution.aggregateIndex > through.aggregateIndex ||
        liveRangeEndpoints.some(
          endpoint =>
            endpoint.aggregateIndex === resolution.aggregateIndex &&
            endpoint.dispositionChainHash !== resolution.dispositionChainHash,
        ),
    )
  ) {
    throw makeZerospinError('node-outcome-conflict');
  }
  if (!installed || base.needsSnapshot || !base.view) {
    return { liveRangeEndpoints, discardedResolutions: resolutions };
  }
  const covered = through.aggregateIndex <= installed.aggregateIndex;
  if (!covered && installed.aggregateIndex !== from.aggregateIndex) {
    return { liveRangeEndpoints, discardedResolutions: resolutions };
  }
  if (!covered) {
    const keys = new Set<string>();
    for (const row of [...delta.upserted, ...delta.deleted]) {
      const key = JSON.stringify([row.modelName, row.id]);
      if (keys.has(key)) throw makeZerospinError('node-resource-range-invalid');
      keys.add(key);
    }
  }
  return {
    liveRangeEndpoints,
    changes: {
      checkpoint: covered ? installed : through,
      view: covered ? base.view : view,
      replace: false,
      delta: covered ? { upserted: [], deleted: [] } : delta,
      resolutions,
    },
  };
}

const resourceCodec = Schema.fromJsonString(ResourceEnvelopeJsonCodec);

async function readOutcomes(
  attachment: IAggregateAttachment,
  base: IConfirmedBase,
  through: number,
  assertCurrent: () => void,
) {
  const resolutions: IAggregatePushResolution[] = [];
  for (;;) {
    const afterPushIndex = base.outcomeIndex + resolutions.length;
    const results = Schema.decodeUnknownEffect(PushPage)(
      await attachment.readPushResolutions({ afterPushIndex, through }),
      strict,
    ).pipe(
      mapParseError({
        code: 'node-outcome-conflict',
        prefix: 'Invalid original push page',
      }),
      Effect.runSync,
    );
    assertCurrent();
    // Empty pages can precede publication. Retry after the Archive reaches H.
    if (results.through < through) {
      throw makeZerospinError('node-push-publication-pending');
    }
    if (
      results.through !== through ||
      (results.hasMore && !results.resolutions.length) ||
      results.resolutions.some(
        (row, index) => row.pushIndex !== afterPushIndex + index + 1,
      )
    ) {
      throw makeZerospinError('node-outcome-conflict');
    }
    resolutions.push(...results.resolutions);
    if (!results.hasMore) return resolutions;
  }
}

/** Leave the SQL gate free over remote reads. Forget the whole transfer on interruption. */
export async function stageConfirmedChanges(
  attachment: IAggregateAttachment,
  base: IConfirmedBase,
  assertCurrent: () => void,
): Promise<IConfirmedChanges> {
  const { checkpoint, view } = base;
  let request: IAggregateResourceRequest =
    base.needsSnapshot ||
    !checkpoint ||
    !view ||
    !matchesAggregateCheckpointView(view, checkpoint)
      ? { afterIndex: null }
      : {
          afterIndex: checkpoint.aggregateIndex,
          dispositionChainHash: checkpoint.dispositionChainHash,
          view,
        };
  const replace = request.afterIndex === null;
  const changes = new Map<string, IEncodedResourceShape | IRef>();
  let previous: IKey | undefined;
  let startedAtIndex: number | null | undefined;
  for (;;) {
    assertCurrent();
    const page: IAggregateResourcePage = Schema.decodeUnknownEffect(
      AggregateResourcePageSchema,
    )(await attachment.readResourceChanges(request), strict).pipe(
      mapParseError({
        code: 'node-resource-page-invalid',
        prefix: 'Invalid Aggregate resource page',
      }),
      Effect.runSync,
    );
    assertCurrent();
    for (const row of page.rows) {
      if (
        (previous && !follows(previous, row)) ||
        (!replace && row.lastIndex <= checkpoint!.aggregateIndex) ||
        !Object.hasOwn(attachment.lock.models, row.modelName)
      ) {
        throw makeZerospinError('node-resource-page-invalid');
      }
      previous = row;
      const key = JSON.stringify([row.modelName, row.resourceId]);
      if (row.deleted) {
        changes.set(key, { modelName: row.modelName, id: row.resourceId });
      } else {
        const resource = Schema.decodeUnknownEffect(resourceCodec)(
          row.resource,
          strict,
        ).pipe(
          mapParseError({
            code: 'node-resource-invalid',
            prefix: 'Invalid selected resource',
          }),
          Effect.runSync,
        );
        if (
          resource.id !== row.resourceId ||
          resource.modelName !== row.modelName ||
          resource.version !== attachment.lock.models[row.modelName]?.version
        ) {
          throw makeZerospinError('node-resource-invalid');
        }
        changes.set(key, resource);
      }
    }
    if (page.cursor) {
      const cursor: IAggregateResourceCursor = page.cursor;
      if (
        !page.rows.length ||
        !previous ||
        cursor.lastIndex !== previous.lastIndex ||
        cursor.modelName !== previous.modelName ||
        cursor.resourceId !== previous.resourceId ||
        (cursor.startedAtIndex !== null) !== replace ||
        (startedAtIndex !== undefined &&
          startedAtIndex !== cursor.startedAtIndex)
      ) {
        throw makeZerospinError('node-resource-page-invalid');
      }
      startedAtIndex = cursor.startedAtIndex;
      request = { cursor };
      continue;
    }
    const through = page.checkpoint.aggregateIndex;
    if (
      !matchesAggregateCheckpointView(
        page.view,
        page.checkpoint,
        replace ? undefined : (view ?? undefined),
      )
    ) {
      throw makeZerospinError('node-resource-view-mismatch');
    }
    if (
      through < (previous?.lastIndex ?? 0) ||
      through < (startedAtIndex ?? 0) ||
      through < (checkpoint?.aggregateIndex ?? 0) ||
      (through === checkpoint?.aggregateIndex &&
        page.checkpoint.dispositionChainHash !==
          checkpoint.dispositionChainHash)
    ) {
      throw makeZerospinError('node-execution-checkpoint-invalid');
    }
    const upserted: IEncodedResourceShape[] = [];
    const deleted: IRef[] = [];
    for (const change of changes.values()) {
      if ('version' in change) upserted.push(change);
      else deleted.push(change);
    }
    const resolutions = await readOutcomes(
      attachment,
      base,
      through,
      assertCurrent,
    );
    return {
      checkpoint: page.checkpoint,
      view: page.view,
      replace,
      delta: { upserted, deleted },
      resolutions,
    };
  }
}
