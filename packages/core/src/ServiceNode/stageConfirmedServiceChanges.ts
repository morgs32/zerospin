import { makeZerospinError, mapParseError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import type { ResourceChangeKeySchema } from '../aggregateSession/AggregateResourceChangesSchema.ts';
import type { IActorDelta } from '../aggregateSession/types.ts';
import { ResourceEnvelopeJsonCodec } from '../models/ResourceEnvelopeJsonCodec.ts';
import type { IEncodedResourceShape, IRef } from '../models/types.ts';
import { matchesServiceCheckpointView } from '../serviceSession/serviceCheckpointView.ts';
import {
  ServicePushResolutionPageSchema,
  type IServicePushResolution,
} from '../serviceSession/ServicePushResolutionSchema.ts';
import {
  ServiceCheckpointViewSchema,
  ServiceResourcePageSchema,
  type IServiceCheckpoint,
  type IServiceResourceCursor,
  type IServiceResourcePage,
  type IServiceResourceRequest,
} from '../serviceSession/ServiceResourceChangesSchema.ts';

import type { IServiceNodeDefinition } from './types.ts';

export type IServiceAttachment = IServiceNodeDefinition & {
  nodeId: string;
  assertCurrent(): void;
  readResourceChanges(
    request: IServiceResourceRequest,
  ): Promise<IServiceResourcePage>;
  readPushResolutions(request: {
    afterPushIndex: number;
    through: number;
  }): Promise<{
    through: number;
    hasMore: boolean;
    resolutions: readonly IServicePushResolution[];
  }>;
};

export interface IConfirmedBase {
  checkpoint: IServiceCheckpoint | null;
  view: string | null;
  outcomeIndex: number;
  needsSnapshot: boolean;
}

export interface IConfirmedChanges {
  checkpoint: IServiceCheckpoint;
  view: string;
  replace: boolean;
  delta: IActorDelta;
  resolutions: readonly IServicePushResolution[];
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
const resourceCodec = Schema.fromJsonString(ResourceEnvelopeJsonCodec);

async function readOutcomes(
  attachment: IServiceAttachment,
  base: IConfirmedBase,
  through: number,
  assertCurrent: () => void,
) {
  const resolutions: IServicePushResolution[] = [];
  for (;;) {
    const afterPushIndex = base.outcomeIndex + resolutions.length;
    const results = Schema.decodeUnknownEffect(
      Schema.toType(ServicePushResolutionPageSchema),
    )(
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
    // Empty pages can precede publication. Retry after the release publishes that position.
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
export async function stageConfirmedServiceChanges(
  attachment: IServiceAttachment,
  base: IConfirmedBase,
  assertCurrent: () => void,
): Promise<IConfirmedChanges> {
  const { checkpoint, view } = base;
  let request: IServiceResourceRequest =
    base.needsSnapshot ||
    !checkpoint ||
    !view ||
    !Schema.is(ServiceCheckpointViewSchema)(view) ||
    !matchesServiceCheckpointView(view, checkpoint)
      ? { afterIndex: null }
      : {
          afterIndex: checkpoint.serviceIndex,
          dispositionChainHash: checkpoint.dispositionChainHash,
          view,
        };
  const replace = request.afterIndex === null;
  const changes = new Map<string, IEncodedResourceShape | IRef>();
  let previous: IKey | undefined;
  let startedAtIndex: number | null | undefined;
  for (;;) {
    assertCurrent();
    const page: IServiceResourcePage = Schema.decodeUnknownEffect(
      ServiceResourcePageSchema,
    )(await attachment.readResourceChanges(request), strict).pipe(
      mapParseError({
        code: 'node-resource-page-invalid',
        prefix: 'Invalid Service resource page',
      }),
      Effect.runSync,
    );
    assertCurrent();
    for (const row of page.rows) {
      if (
        (previous && !follows(previous, row)) ||
        (!replace && row.lastIndex <= checkpoint!.serviceIndex) ||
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
      const cursor: IServiceResourceCursor = page.cursor;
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
    const through = page.checkpoint.serviceIndex;
    if (
      !matchesServiceCheckpointView(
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
      through < (checkpoint?.serviceIndex ?? 0) ||
      (through === checkpoint?.serviceIndex &&
        (page.checkpoint.dispositionChainHash !==
          checkpoint.dispositionChainHash ||
          (!replace && page.view !== view)))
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
