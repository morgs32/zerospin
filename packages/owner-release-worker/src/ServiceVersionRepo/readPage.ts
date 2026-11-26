import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import type { IAnyModels } from '@zerospin/core/models/types';
import { makeResourceFromEncodedRow } from '@zerospin/core/Node/resourceEnvelope';
import type { IAnyServiceRelease } from '@zerospin/core/service/types';
import { makeZerospinError } from '@zerospin/error';
import { genesisDispositionChainHash } from '@zerospin/system-worker/serviceDispositionChainHash/serviceDispositionChainHash';
import type {
  IServiceResourceCursor,
  IServiceResourcePage,
  IServiceResourceRow,
} from '@zerospin/system-worker/ServiceVersionRepo/types';
import { asc, eq, inArray, sql } from 'drizzle-orm';
import * as Schema from 'effect/Schema';

import { serviceVersionRepoDbConfig } from './serviceVersionRepoDbConfig.js';

const position = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
);
const pageRequest = Schema.Struct({
  cursor: Schema.NullOr(
    Schema.Struct({
      lastIndex: position,
      modelName: Schema.NonEmptyString,
      resourceId: Schema.NonEmptyString,
    }),
  ),
  minimumServiceIndex: position,
});

/** Read live resources and the final inclusive checkpoint from one materialization. */
export function readPage(
  db: IDb,
  release: IAnyServiceRelease,
  cursor: IServiceResourceCursor | null,
  minimumServiceIndex: number,
): IServiceResourcePage {
  if (!Schema.is(pageRequest)({ cursor, minimumServiceIndex })) {
    throw makeZerospinError('service-branch-cursor-invalid');
  }
  return db.transaction(tx => {
    const { head, changes } = readChangeIndex(tx, cursor);
    if (
      (release.branchFrom !== undefined && head.branchThrough === null) ||
      head.serviceIndex < minimumServiceIndex
    ) {
      throw makeZerospinError({
        code: 'service-branch-predecessor-pending',
        extra: {
          minimumServiceIndex,
          materializedThrough: head.serviceIndex,
          retryable: true,
        },
      });
    }
    const candidates = changes.slice(0, 64);
    const liveByModel = Map.groupBy(
      candidates.filter(change => !change.deleted),
      change => change.modelName,
    );
    const modelPages = new Map<string, ReturnType<typeof readModelPage>>();
    const rows: IServiceResourceRow[] = [];
    let bytes = 0;
    for (const change of candidates) {
      if (change.deleted) {
        rows.push({ ...change, deleted: true, resource: null });
        continue;
      }
      let modelPage = modelPages.get(change.modelName);
      if (modelPage === undefined) {
        const ids = liveByModel
          .get(change.modelName)!
          .map(row => row.resourceId);
        modelPage = readModelPage(tx, release.models, change.modelName, ids);
        modelPages.set(change.modelName, modelPage);
      }
      const resource = modelPage(change.resourceId);
      bytes += new TextEncoder().encode(resource).byteLength;
      if (rows.length > 0 && bytes > 1_048_576) {
        return { rows, checkpoint: null };
      }
      rows.push({ ...change, deleted: false, resource });
    }
    return {
      rows,
      checkpoint:
        changes.length > 64
          ? null
          : {
              caughtUpThrough: head.serviceIndex,
              dispositionChainHash: head.dispositionChainHash,
            },
    };
  });
}

/** Load a model once. Encode its rows only as they are reached in global cursor order. */
function readModelPage(
  tx: ITx,
  models: IAnyModels,
  modelName: string,
  resourceIds: string[],
) {
  const model = models[modelName];
  if (model === undefined) {
    throw makeZerospinError('service-branch-model-missing');
  }
  const table = model.drizzleSchema;
  const records = tx
    .select()
    .from(table)
    .where(inArray(table.id, resourceIds))
    .all();
  const byId = new Map<string, (typeof records)[number]>(
    records.map(row => [row.id, row]),
  );
  return (resourceId: string) => {
    const row = byId.get(resourceId);
    if (row === undefined) {
      throw makeZerospinError('service-branch-resource-missing');
    }
    return JSON.stringify(makeResourceFromEncodedRow(row, model));
  };
}

function readChangeIndex(tx: ITx, cursor: IServiceResourceCursor | null) {
  const { resourceChanges, materializationHead, branchImport } =
    serviceVersionRepoDbConfig.schema;
  const page = tx
    .select({
      lastIndex: resourceChanges.lastIndex,
      modelName: resourceChanges.modelName,
      resourceId: resourceChanges.resourceId,
      deleted: resourceChanges.deleted,
    })
    .from(resourceChanges)
    .where(
      cursor === null
        ? undefined
        : sql`(${resourceChanges.lastIndex}, ${resourceChanges.modelName}, ${resourceChanges.resourceId}) > (${cursor.lastIndex}, ${cursor.modelName}, ${cursor.resourceId})`,
    )
    .orderBy(
      asc(resourceChanges.lastIndex),
      asc(resourceChanges.modelName),
      asc(resourceChanges.resourceId),
    )
    .limit(65)
    .as('page');
  // The singleton anchor returns a checkpoint even when the final page has no rows.
  const indexed = tx
    .select({
      change: {
        lastIndex: page.lastIndex,
        modelName: page.modelName,
        resourceId: page.resourceId,
        deleted: page.deleted,
      },
      serviceIndex: materializationHead.serviceIndex,
      dispositionChainHash: materializationHead.dispositionChainHash,
      branchThrough: branchImport.caughtUpThrough,
    })
    .from(sql`(select 1) as anchor`)
    .leftJoin(materializationHead, eq(materializationHead.singletonId, 1))
    .leftJoin(branchImport, eq(branchImport.singletonId, 1))
    .leftJoin(page, sql`true`)
    .orderBy(asc(page.lastIndex), asc(page.modelName), asc(page.resourceId))
    .all();
  const first = indexed[0]!;
  return {
    head: {
      serviceIndex: first.serviceIndex ?? 0,
      dispositionChainHash:
        first.dispositionChainHash ?? genesisDispositionChainHash(),
      branchThrough: first.branchThrough,
    },
    changes: indexed.flatMap(({ change }) => (change === null ? [] : [change])),
  };
}
