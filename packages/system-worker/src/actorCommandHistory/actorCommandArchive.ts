import type { IHistoryRequest } from '@zerospin/core/commandHistory/CommandHistorySchema';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { isEqual } from 'es-toolkit';

import {
  archiveSize,
  commands,
  decodeHistoryRequest,
  encodeRow,
  readRow,
  readRows,
  readTip,
  validateActorCommand,
  type IHistoryCommand,
  type IHistoryRow,
} from './actorCommandStorage.js';

export function actorCommandArchive<
  KEY extends { actorName: string },
  COMMAND extends IHistoryCommand,
>(props: {
  db: IDb;
  activate: () => Promise<void>;
  key: KEY;
  firstActorCommandIndex: number;
  keySchema: Schema.Schema<KEY>;
  commandSchema: Schema.Schema<COMMAND>;
}) {
  const {
    db,
    activate,
    key,
    firstActorCommandIndex: first,
    commandSchema,
    keySchema,
  } = props;

  // A lost reply leaves the original in the Chain until this exact pair is
  // acknowledged. Reusing a position for another command would fork history.
  const append = Effect.fn('ActorCommandArchive.append')(function* (
    input: IHistoryRow<COMMAND> & { sourceKey: KEY },
  ) {
    const command = yield* validateActorCommand({
      key,
      keySchema,
      commandSchema,
      command: input.command,
      sourceKey: input.sourceKey,
    });
    const actorCommandIndex = yield* Schema.decodeUnknownEffect(
      Schema.Number.check(
        Schema.isInt(),
        Schema.isBetween({ minimum: first, maximum: first + archiveSize - 1 }),
      ),
    )(input.actorCommandIndex).pipe(
      mapParseError({
        code: 'actor-command-index-invalid',
        prefix: 'Invalid Archive position',
      }),
    );
    yield* Effect.promise(activate);
    yield* makeTx('ActorCommandArchive.appendTx')(function* (tx: ITx) {
      const tip = readTip(tx) ?? first - 1;
      if (actorCommandIndex <= tip) {
        if (
          !isEqual(
            readRow(tx, commandSchema, actorCommandIndex).command,
            command,
          )
        ) {
          return yield* makeZerospinError('actor-command-conflict');
        }
        return;
      }
      if (actorCommandIndex !== tip + 1) {
        return yield* makeZerospinError('actor-command-history-gap');
      }
      tx.insert(commands)
        .values(encodeRow({ actorCommandIndex, command }))
        .run();
    })(db);
  });

  const readPage = Effect.fn('ActorCommandArchive.readPage')(function* (
    input: IHistoryRequest,
  ) {
    const { beforeActorCommandIndex, limit } =
      yield* decodeHistoryRequest(input);
    yield* Effect.promise(activate);
    const through = Math.min(
      readTip(db) ?? first - 1,
      (beforeActorCommandIndex ?? Number.MAX_SAFE_INTEGER) - 1,
    );
    return readRows({ db, commandSchema, first, through, limit }).rows;
  });
  return { append, readPage };
}
