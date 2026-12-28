import type { IDb } from '@zerospin/core/drizzle/types';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import {
  makeZerospinError,
  prettyUnknownFailure,
  type IZerospinError,
} from '@zerospin/error';
import * as Effect from 'effect/Effect';

import { type actorChainDbConfig } from './actorChainDbConfig.js';
import { readLocalActorPage } from './actorPublication.js';
import type { IActorRow } from './actorRows.js';
import {
  actorVersionArchiveSize,
  type IActorVersionArchive,
} from './actorVersionArchive.js';

type IHead = typeof actorChainDbConfig.schema.historyHeads.$inferSelect;
export type IVersionPages<SOURCE, COMMAND, PAGE> = {
  db: IDb;
  toRow: (command: COMMAND) => IActorRow;
  fromRow: (row: IActorRow) => COMMAND;
  archiveAt: (
    source: SOURCE,
    first: number,
  ) => Effect.Effect<
    IActorVersionArchive<SOURCE, COMMAND, PAGE>,
    IZerospinError
  >;
  archivePage: (after: number, through: number, limit: number) => PAGE;
};

function archiveTransportFailure(cause: unknown) {
  return makeZerospinError({
    code: 'actor-archive-transport-failed',
    cause: prettyUnknownFailure(cause),
  });
}

export function versionPages<SOURCE, COMMAND, PAGE>(
  props: IVersionPages<SOURCE, COMMAND, PAGE>,
) {
  const { db, toRow, fromRow, archiveAt, archivePage } = props;

  // Each page stays in one physical range. Readers refresh the location on
  // the next call because an intervening append can relocate the local suffix.
  const page = Effect.fn('ActorChain.versionPage')(function* (props: {
    sourceKey: SOURCE;
    head: IHead;
    after: number;
    through: number;
    limit: number;
  }) {
    const { sourceKey, head, after, through, limit } = props;
    if (after >= head.archivedThrough) {
      return yield* readLocalActorPage({
        db,
        version: head,
        after,
        through,
        limit,
        fromRow,
      });
    }
    const first =
      head.initialIndex +
      1 +
      Math.floor((after - head.initialIndex) / actorVersionArchiveSize) *
        actorVersionArchiveSize;
    const archive = yield* archiveAt(sourceKey, first);
    const last = Math.min(through, first + actorVersionArchiveSize - 1);
    const { commands } = yield* Effect.tryPromise({
      try: () => archive.getPage(archivePage(after, last, limit)),
      catch: archiveTransportFailure,
    }).pipe(Effect.flatMap(readRpcEnvelope));
    if (
      !commands.length ||
      commands.length > limit ||
      commands.length > last - after ||
      commands.some((command, i) => toRow(command).ownerIndex !== after + i + 1)
    ) {
      return yield* makeZerospinError('projection-history-command-missing');
    }
    return commands;
  });

  // Archive only a previously committed range. Sending fresh rows before their
  // synchronous append would leave uncommitted data in an immutable Archive.
  const relocate = Effect.fn('ActorChain.relocateRange')(function* (props: {
    sourceKey: SOURCE;
    head: IHead;
  }) {
    const { sourceKey, head } = props;
    const through = head.archivedThrough + actorVersionArchiveSize;
    if (head.ownerIndex < through) return head.archivedThrough;
    const archive = yield* archiveAt(sourceKey, head.archivedThrough + 1);
    let after = head.archivedThrough;
    while (after < through) {
      const commands = yield* readLocalActorPage({
        db,
        version: head,
        after,
        through,
        limit: actorVersionArchiveSize,
        fromRow,
      });
      yield* Effect.tryPromise({
        try: () => archive.appendExposedCommands({ sourceKey, commands }),
        catch: archiveTransportFailure,
      }).pipe(Effect.flatMap(readRpcEnvelope));
      after += commands.length;
    }
    return through;
  });
  return { page, relocate };
}
