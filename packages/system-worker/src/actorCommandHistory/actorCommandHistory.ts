import type { IHistoryRequest } from '@zerospin/core/commandHistory/CommandHistorySchema';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import {
  makeZerospinError,
  type IZerospinError,
  type IZerospinErrorJson,
} from '@zerospin/error';
import type { IRpcEnvelope } from '@zerospin/logger';
import { eq } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import type * as Schema from 'effect/Schema';
import * as Semaphore from 'effect/Semaphore';
import { isEqual } from 'es-toolkit';

import { archiveTransportFailure } from '../actorVersionHistory/archiveTransportFailure.js';
import type { IRepoAlarms } from '../makeDORepo/makeRepoAlarms.js';

import {
  archiveSize,
  commands,
  decodeHistoryRequest,
  encodeRow,
  pageBytes,
  readRow,
  readRows,
  readTip,
  recentCommands,
  validateActorCommand,
  type IHistoryCommand,
  type IHistoryRow,
} from './actorCommandStorage.js';

interface IArchive<KEY, COMMAND> {
  append(
    input: IHistoryRow<COMMAND> & { sourceKey: KEY },
  ): Promise<IRpcEnvelope<void, IZerospinErrorJson>>;
  readPage(
    input: IHistoryRequest,
  ): Promise<IRpcEnvelope<readonly IHistoryRow<COMMAND>[], IZerospinErrorJson>>;
}

/** Both families retain their own sparse owner index and share this dense private sequence. */
export function actorCommandHistory<
  KEY extends { actorName: string },
  COMMAND extends IHistoryCommand,
>(props: {
  db: IDb;
  commitWithRecovery: IRepoAlarms<never>['commitWithRecovery'];
  activate: () => Promise<void>;
  key: KEY;
  keySchema: Schema.Schema<KEY>;
  commandSchema: Schema.Schema<COMMAND>;
  sourceIndex: (command: COMMAND) => number;
  getArchive: (props: {
    key: KEY & { firstActorCommandIndex: number };
  }) => Effect.Effect<IArchive<KEY, COMMAND>, IZerospinError>;
}) {
  const {
    db,
    activate,
    commitWithRecovery,
    key,
    keySchema,
    commandSchema,
    sourceIndex,
    getArchive,
  } = props;
  const appendGate = Semaphore.makeUnsafe(1);
  const archiveAt = (index: number) =>
    getArchive({
      key: {
        ...key,
        firstActorCommandIndex:
          Math.floor((index - 1) / archiveSize) * archiveSize + 1,
      },
    });

  const readArchive = Effect.fn('ActorChain.readArchive')(function* (
    through: number,
    limit: number,
  ) {
    const archive = yield* archiveAt(through);
    const rows = yield* Effect.tryPromise({
      try: () =>
        archive.readPage({ beforeActorCommandIndex: through + 1, limit }),
      catch: archiveTransportFailure,
    }).pipe(Effect.flatMap(readRpcEnvelope));
    if (
      !rows.length ||
      rows.some(
        (row, offset) =>
          row.actorCommandIndex !== through - offset ||
          row.command.actorName !== key.actorName,
      )
    ) {
      return yield* makeZerospinError('actor-command-history-gap');
    }
    return rows;
  });

  // A delayed duplicate can outlive the reply to its retry. The sparse owner
  // indices increase with the dense positions, so even a relocated command can
  // be verified without keeping a second index or scanning the full history.
  const checkEarlierDelivery = Effect.fn('ActorChain.checkEarlierDelivery')(
    function* (command: COMMAND, tip: number) {
      let low = 1;
      let high = tip - 1;
      while (low <= high) {
        const index = low + Math.floor((high - low) / 2);
        const row =
          index > tip - recentCommands
            ? readRow(db, commandSchema, index)
            : (yield* readArchive(index, 1))[0]!;
        if (sourceIndex(row.command) < sourceIndex(command)) {
          low = index + 1;
        } else if (sourceIndex(row.command) > sourceIndex(command)) {
          high = index - 1;
        } else if (isEqual(row.command, command)) {
          return;
        } else {
          break;
        }
      }
      return yield* makeZerospinError('actor-command-conflict');
    },
  );

  /*
   * 1. Verify the only source and check its last durable delivery.
   * 2. Copy the oldest row before advancing the window.
   * 3. Publish the next position and retire the copied row together.
   */
  const append = Effect.fn('ActorChain.appendOriginalCommand')(
    function* (input: { sourceKey: KEY; command: COMMAND }) {
      // 1 — The owner retries its oldest pending command until acknowledged.
      // Gaps in sourceIndex belong to other Actors or identities.
      const command = yield* validateActorCommand({
        key,
        keySchema,
        commandSchema,
        command: input.command,
        sourceKey: input.sourceKey,
      });
      yield* Effect.promise(activate);
      const tip = readTip(db) ?? 0;
      if (tip) {
        const previous = readRow(db, commandSchema, tip).command;
        if (sourceIndex(command) < sourceIndex(previous)) {
          return yield* checkEarlierDelivery(command, tip);
        }
        // The source Chain's UUIDv7 sequence strictly increases, so reusing
        // an archived ID at a later owner index also contradicts its tip.
        if (isEqual(command, previous)) return;
        if (
          sourceIndex(command) === sourceIndex(previous) ||
          command.id <= previous.id
        ) {
          return yield* makeZerospinError('actor-command-conflict');
        }
      }
      if (!Number.isSafeInteger(tip + 1)) {
        return yield* makeZerospinError('actor-command-index-invalid');
      }

      // 2 — A failed append leaves the local copy and publication head intact.
      const retire = tip + 1 - recentCommands;
      if (retire > 0) {
        const row = readRow(db, commandSchema, retire);
        const archive = yield* archiveAt(retire);
        yield* Effect.tryPromise({
          try: () => archive.append({ sourceKey: key, ...row }),
          catch: archiveTransportFailure,
        }).pipe(Effect.flatMap(readRpcEnvelope));
      }

      // 3 — A replay after this commit finds the exact command at the tip.
      yield* makeTx('ActorChain.appendOriginalCommandTx')(function* (tx: ITx) {
        if (retire > 0) {
          tx.delete(commands)
            .where(eq(commands.actorCommandIndex, retire))
            .run();
        }
        tx.insert(commands)
          .values(encodeRow({ actorCommandIndex: tip + 1, command }))
          .run();
      })(db).pipe(commitWithRecovery);
    },
    effect => effect.pipe(appendGate.withPermits(1)),
  );

  const readPage = Effect.fn('ActorChain.readPage')(function* (
    input: IHistoryRequest,
  ) {
    const { beforeActorCommandIndex, limit } =
      yield* decodeHistoryRequest(input);
    yield* Effect.promise(activate);
    // Capture the full local suffix before any remote await. Concurrent
    // relocation can only copy these same positions into the immutable prefix.
    const tip = readTip(db) ?? 0;
    const through =
      beforeActorCommandIndex === undefined
        ? tip
        : Math.min(tip, beforeActorCommandIndex - 1);
    const first = Math.max(1, tip + 1 - recentCommands);
    const local = readRows({ db, commandSchema, first, through, limit });
    const { rows } = local;
    let bytes = local.bytes;
    let next = through - rows.length;
    while (
      next > 0 &&
      next < first &&
      rows.length < limit &&
      bytes < pageBytes
    ) {
      const older = yield* readArchive(next, limit - rows.length);
      for (const row of older) {
        bytes += new TextEncoder().encode(JSON.stringify(row)).byteLength;
        if (rows.length && bytes > pageBytes) break;
        rows.push(row);
        next--;
      }
    }
    return {
      commands: rows.map(({ actorCommandIndex, command }) => ({
        ...command,
        actorCommandIndex,
      })),
      hasOlder: next > 0,
    };
  });

  return { append, readPage, readTip: () => readTip(db) ?? 0 };
}
