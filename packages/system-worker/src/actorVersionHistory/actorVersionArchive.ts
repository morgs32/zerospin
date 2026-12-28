import { makeDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import {
  makeZerospinError,
  mapParseError,
  type IZerospinErrorJson,
} from '@zerospin/error';
import type { IRpcEnvelope } from '@zerospin/logger';
import { desc } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { isEqual } from 'es-toolkit';

import { commandResolutions, exposedCommands } from './actorChainDbConfig.js';
import {
  decodeActorPublications,
  maxPublicationPageSize,
  readLocalActorPage,
} from './actorPublication.js';
import {
  appendActorRow,
  readActorRow,
  versionFilter,
  type IActorRow,
  type IActorVersion,
} from './actorRows.js';

export const actorVersionArchiveDbConfig = makeDbConfig({
  tables: { exposedCommands, commandResolutions },
});

export const actorVersionArchiveSize = 64;
export const ArchiveCursorSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
);
export const ArchiveLimitSchema = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: maxPublicationPageSize }),
);

export interface IActorVersionArchive<KEY, COMMAND, PAGE> {
  appendExposedCommands(input: {
    sourceKey: KEY;
    commands: readonly COMMAND[];
  }): Promise<IRpcEnvelope<void, IZerospinErrorJson>>;
  getPage(
    input: PAGE,
  ): Promise<
    IRpcEnvelope<{ commands: readonly COMMAND[] }, IZerospinErrorJson>
  >;
}

export function actorVersionArchive<
  KEY,
  COMMAND,
  PAGE extends { limit: number },
>(props: {
  db: IDb;
  activate: () => Promise<void>;
  key: KEY;
  expectedClaims: Readonly<Record<string, unknown>>;
  first: number;
  version: IActorVersion;
  keySchema: Schema.Schema<KEY>;
  commandSchema: Schema.Schema<COMMAND>;
  pageSchema: Schema.Schema<PAGE>;
  bounds: (page: PAGE) => { after: number; through: number };
  toRow: (command: COMMAND) => IActorRow;
  fromRow: (row: IActorRow) => COMMAND;
}) {
  const {
    db,
    activate,
    first,
    version,
    key,
    expectedClaims,
    keySchema,
    commandSchema,
    pageSchema,
    bounds,
    toRow,
    fromRow,
  } = props;
  const appendExposedCommands = Effect.fn(
    'ActorVersionArchive.appendExposedCommands',
  )(function* (input: { sourceKey: KEY; commands: readonly COMMAND[] }) {
    const { sourceKey, commands } = yield* Schema.decodeUnknownEffect(
      Schema.Struct({
        sourceKey: Schema.toType(keySchema),
        commands: Schema.Unknown,
      }),
    )(input, { onExcessProperty: 'error' }).pipe(
      mapParseError({
        code: 'exposed-command-invalid',
        prefix: 'Invalid archived Actor publication',
      }),
    );
    if (!isEqual(sourceKey, key)) {
      return yield* makeZerospinError('projection-history-source-mismatch');
    }
    const rows = yield* decodeActorPublications({
      commandSchema,
      expectedClaims,
      commands,
      toRow,
    });
    const start = rows[0]!.ownerIndex;
    if (
      start < first ||
      start - first + rows.length > actorVersionArchiveSize
    ) {
      return yield* makeZerospinError('exposed-command-index-gap');
    }
    yield* Effect.promise(activate);
    yield* makeTx('ActorVersionArchive.appendTx')(function* (tx: ITx) {
      // Only an exact prefix can be retried after losing the Archive acknowledgement.
      if (start > first && !readActorRow(tx, version, start - 1)) {
        return yield* makeZerospinError('exposed-command-index-gap');
      }
      for (const row of rows) {
        const retained = readActorRow(tx, version, row.ownerIndex);
        if (retained) {
          if (!isEqual(retained, row)) {
            return yield* makeZerospinError('exposed-command-conflict');
          }
          continue;
        }
        yield* appendActorRow(tx, version, row);
      }
    })(db);
  });

  const getPage = Effect.fn('ActorVersionArchive.getPage')(function* (
    input: PAGE,
  ) {
    const page = yield* Schema.decodeUnknownEffect(Schema.toType(pageSchema))(
      input,
      { onExcessProperty: 'error' },
    ).pipe(
      mapParseError({
        code: 'session-replay-cursor-invalid',
        prefix: 'Invalid Actor Archive page',
      }),
    );
    const { after, through } = bounds(page);
    if (after > through) {
      return yield* makeZerospinError('session-replay-cursor-invalid');
    }
    yield* Effect.promise(activate);
    const table = actorVersionArchiveDbConfig.schema.exposedCommands;
    const last =
      db
        .select({ index: table.ownerIndex })
        .from(table)
        .where(versionFilter(table, version))
        .orderBy(desc(table.ownerIndex))
        .limit(1)
        .get()?.index ?? first - 1;
    const commands = yield* readLocalActorPage({
      db,
      version,
      after: Math.max(after, first - 1),
      through: Math.min(through, last),
      limit: page.limit,
      fromRow,
    });
    return { commands };
  });
  return { appendExposedCommands, getPage };
}
