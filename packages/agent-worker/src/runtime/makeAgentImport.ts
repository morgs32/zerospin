import { Buffer } from 'node:buffer';

import type { IAgentRelease } from '@zerospin/core/agent/AgentReleaseSchema';
import type { ITx } from '@zerospin/core/drizzle/types';
import { makeEncodedRowFromResource } from '@zerospin/core/Node/resourceEnvelope';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import { agentRepoDbConfig } from '@zerospin/system-worker/agentRepo/agentRepoDbConfig';
import { ImportedResourceCheckpointSchema } from '@zerospin/system-worker/resourceBranch/ImportedActorEnrollment';
import type {
  IResourceBranchCursor,
  IResourceBranchPage,
} from '@zerospin/system-worker/resourceBranch/resourceBranch';
import { and, asc, eq, sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { mapValues, pick } from 'es-toolkit';

const { importResources: staged, importCursor } = agentRepoDbConfig.schema;
const { tables } = agentRepoDbConfig;
const position = {
  lastIndex: Schema.Int.check(
    Schema.isBetween({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
  ),
  modelName: Schema.NonEmptyString,
  resourceId: Schema.NonEmptyString,
};
const OwnerPage = Schema.Struct({
  checkpoint: Schema.NullOr(ImportedResourceCheckpointSchema),
  rows: Schema.Array(
    Schema.Union([
      Schema.Struct({
        ...position,
        deleted: Schema.Literal(true),
        resource: Schema.Null,
      }),
      Schema.Struct({
        ...position,
        deleted: Schema.Literal(false),
        resource: Schema.String,
      }),
    ]),
  ),
});

function follows(cursor: IResourceBranchCursor, row: IResourceBranchCursor) {
  if (cursor.lastIndex !== row.lastIndex) {
    return cursor.lastIndex < row.lastIndex;
  }
  // Match readResourceChangePage's SQLite BINARY order, including across pages.
  const field = cursor.modelName === row.modelName ? 'resourceId' : 'modelName';
  return (
    Buffer.compare(Buffer.from(cursor[field]), Buffer.from(row[field])) < 0
  );
}

export function readImportCursor(db: Pick<ITx, 'select'>) {
  return (
    db
      .select({
        lastIndex: importCursor.lastIndex,
        modelName: importCursor.modelName,
        resourceId: importCursor.resourceId,
      })
      .from(importCursor)
      .get() ?? null
  );
}

export function clearImport(tx: ITx) {
  tx.delete(staged).run();
  tx.delete(importCursor).run();
}

/*
 * The owner may update or delete an earlier resource while paging. Keep only
 * its latest projected fields and defer every dueAt call until the final page.
 */
export function makeAgentImport(agent: IAgentRelease) {
  const codecs = mapValues(agent.projections, projection => {
    const codec = Schema.toCodecJson(Schema.toEncoded(projection.table.codec));
    return {
      encode: Schema.encodeUnknownSync(codec),
      decode: Schema.decodeUnknownSync(codec),
      fields: Object.keys(projection.table.shape),
      model: projection.model,
    };
  });

  const stagePage = Effect.fn('AgentRepo.stagePage')(function* (props: {
    tx: ITx;
    cursor: IResourceBranchCursor | null;
    input: IResourceBranchPage;
  }) {
    const { tx, cursor, input } = props;
    const { rows, checkpoint } = yield* Schema.decodeUnknownEffect(OwnerPage)(
      input,
      { onExcessProperty: 'error' },
    ).pipe(
      mapParseError({
        code: 'branch-resource-invalid',
        prefix: 'Invalid Agent import page',
      }),
    );
    const last = rows.at(-1) ?? cursor;
    if (
      (!checkpoint && !rows.length) ||
      (checkpoint && last && last.lastIndex > checkpoint.caughtUpThrough)
    ) {
      return yield* makeZerospinError('branch-resource-invalid');
    }
    let previous = cursor;
    for (const row of rows) {
      if (previous && !follows(previous, row)) {
        return yield* makeZerospinError('branch-resource-invalid');
      }
      previous = row;
      const { modelName, resourceId } = row;
      if (!Object.hasOwn(codecs, modelName)) continue;
      if (row.deleted) {
        tx.delete(staged)
          .where(
            and(
              eq(staged.modelName, modelName),
              eq(staged.resourceId, resourceId),
            ),
          )
          .run();
        continue;
      }
      const codec = codecs[modelName]!;
      const fields = yield* Effect.try({
        try: () => {
          const resource = makeEncodedRowFromResource(
            JSON.parse(row.resource),
            codec.model,
          );
          if (resource.id !== resourceId) {
            throw makeZerospinError('branch-resource-invalid');
          }
          return JSON.stringify(codec.encode(pick(resource, codec.fields)));
        },
        catch: () => makeZerospinError('branch-resource-invalid'),
      });
      const stagedRow = yield* tables.importResources.encodeRow({
        modelName,
        resourceId,
        fields,
      });
      tx.insert(staged)
        .values(stagedRow)
        .onConflictDoUpdate({
          target: [staged.modelName, staged.resourceId],
          set: { fields: stagedRow.fields },
        })
        .run();
    }
    if (!checkpoint && last) {
      const { lastIndex, modelName, resourceId } = last;
      const progress = yield* tables.importCursor.encodeRow({
        singletonId: 1,
        lastIndex,
        modelName,
        resourceId,
      });
      tx.insert(importCursor)
        .values(progress)
        .onConflictDoUpdate({ target: importCursor.singletonId, set: progress })
        .run();
    }
    return checkpoint;
  });

  function* resources(tx: ITx) {
    let cursor: { modelName: string; resourceId: string } | undefined;
    for (;;) {
      const rows = tx
        .select()
        .from(staged)
        .where(
          cursor
            ? sql`(${staged.modelName},${staged.resourceId}) > (${cursor.modelName},${cursor.resourceId})`
            : undefined,
        )
        .orderBy(asc(staged.modelName), asc(staged.resourceId))
        .limit(64)
        .all();
      if (!rows.length) return;
      for (const { modelName, resourceId, fields } of rows) {
        const codec = codecs[modelName]!;
        yield {
          ...codec.decode(JSON.parse(fields)),
          modelName,
          version: codec.model.version,
          id: resourceId,
        };
        cursor = { modelName, resourceId };
      }
    }
  }

  return { stagePage, resources };
}
