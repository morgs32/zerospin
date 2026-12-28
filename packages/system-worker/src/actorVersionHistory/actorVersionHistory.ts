import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import { and, lte } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import * as Semaphore from 'effect/Semaphore';
import { isEqual } from 'es-toolkit';

import type { IRepoAlarms } from '../makeDORepo/makeRepoAlarms.js';
import { ImportedResourceCheckpointSchema } from '../resourceBranch/ImportedActorEnrollment.js';

import { actorChainDbConfig } from './actorChainDbConfig.js';
import {
  decodeActorPublications,
  maxPublicationPageSize,
  publicationPage,
} from './actorPublication.js';
import {
  appendActorRow,
  readActorRow,
  versionFilter,
  type IActorRow,
  type IActorVersion,
} from './actorRows.js';
import {
  missingPositions,
  recordResolutionPosition,
  resolvedThrough,
  validateResolutions,
  type IResolutionOwner,
} from './nodeResolutions.js';
import { versionPages, type IVersionPages } from './versionPages.js';

const { historyHeads, commandResolutions, exposedCommands } =
  actorChainDbConfig.schema;
type ICheckpoint = typeof ImportedResourceCheckpointSchema.Type;

export type IActorStorage = {
  db: IDb;
  activate: () => Promise<void>;
  commitWithRecovery: IRepoAlarms<never>['commitWithRecovery'];
};

const initialize = makeTx('ActorChain.initializeCheckpoint')(function* (
  tx: ITx,
  version: IActorVersion,
  checkpoint: ICheckpoint,
) {
  const existing = tx
    .select()
    .from(historyHeads)
    .where(versionFilter(historyHeads, version))
    .get();
  const { caughtUpThrough, dispositionChainHash } = checkpoint;
  if (existing) {
    if (
      existing.initialIndex !== caughtUpThrough ||
      existing.initialDispositionChainHash !== dispositionChainHash
    ) {
      return yield* makeZerospinError('actor-initial-checkpoint-conflict');
    }
    return;
  }
  tx.insert(historyHeads)
    .values({
      ...version,
      initialIndex: caughtUpThrough,
      initialDispositionChainHash: dispositionChainHash,
      ownerIndex: caughtUpThrough,
      dispositionChainHash,
      archivedThrough: caughtUpThrough,
    })
    .run();
});

const retain = makeTx('ActorChain.retainSelected')(function* (
  tx: ITx,
  version: IActorVersion,
  rows: readonly IActorRow[],
  archivedThrough: number,
) {
  // Delete only acknowledged rows. A failed write keeps the complete local
  // prefix so a retry can repeat the identical Archive append.
  for (const table of [commandResolutions, exposedCommands]) {
    tx.delete(table)
      .where(
        and(
          versionFilter(table, version),
          lte(table.ownerIndex, archivedThrough),
        ),
      )
      .run();
  }
  for (const row of rows) {
    recordResolutionPosition({ tx, version, row });
    yield* appendActorRow(tx, version, row);
  }
  const last = rows.at(-1)!;
  tx.update(historyHeads)
    .set({
      ownerIndex: last.ownerIndex,
      dispositionChainHash: last.dispositionChainHash,
      archivedThrough,
    })
    .where(versionFilter(historyHeads, version))
    .run();
});

export function actorVersionHistory<KEY, SOURCE, COMMAND, PAGE>(
  props: IActorStorage &
    IVersionPages<SOURCE, COMMAND, PAGE> & {
      key: KEY;
      sourceSchema: Schema.Schema<SOURCE>;
      commandSchema: Schema.Schema<COMMAND>;
      expectedClaims: Readonly<Record<string, unknown>>;
      split: (source: SOURCE) => { key: KEY; version: IActorVersion };
      genesis: () => string;
    },
) {
  const {
    db,
    activate,
    commitWithRecovery,
    key: boundKey,
    sourceSchema,
    commandSchema,
    expectedClaims,
    split,
    genesis,
    toRow,
  } = props;
  const { page, relocate } = versionPages(props);
  function parseSource(sourceKey: SOURCE) {
    if (
      Schema.decodeUnknownResult(Schema.toType(sourceSchema), {
        onExcessProperty: 'error',
      })(sourceKey)._tag === 'Failure'
    ) {
      return;
    }
    const { key, version } = split(sourceKey);
    return isEqual(key, boundKey) ? version : undefined;
  }
  function readHead(sourceKey: SOURCE) {
    const version = parseSource(sourceKey);
    return version
      ? db
          .select()
          .from(historyHeads)
          .where(versionFilter(historyHeads, version))
          .get()
      : undefined;
  }
  const initializeCheckpoint = Effect.fn('ActorChain.initialize')(
    function* (input: { sourceKey: SOURCE; checkpoint: ICheckpoint }) {
      const { sourceKey, checkpoint: offered } = input;
      const version = parseSource(sourceKey);
      if (!version) {
        return yield* makeZerospinError('projection-history-source-mismatch');
      }
      const checkpoint = yield* Schema.decodeUnknownEffect(
        ImportedResourceCheckpointSchema,
      )(offered, { onExcessProperty: 'error' }).pipe(
        mapParseError({
          code: 'actor-initial-checkpoint-conflict',
          prefix: 'Invalid first actor checkpoint',
        }),
      );
      if (
        checkpoint.caughtUpThrough === 0 &&
        checkpoint.dispositionChainHash !== genesis()
      ) {
        return yield* makeZerospinError('actor-initial-checkpoint-conflict');
      }
      yield* Effect.promise(activate);
      yield* initialize(db, version, checkpoint).pipe(commitWithRecovery);
    },
  );

  const load = Effect.fn('ActorChain.loadVersion')(function* (props: {
    sourceKey: SOURCE;
  }) {
    const { sourceKey } = props;
    const version = parseSource(sourceKey);
    if (!version) {
      return yield* makeZerospinError('projection-history-source-mismatch');
    }
    yield* Effect.promise(activate);
    const head = db
      .select()
      .from(historyHeads)
      .where(versionFilter(historyHeads, version))
      .get();
    if (!head) {
      return yield* makeZerospinError('actor-initial-checkpoint-missing');
    }
    return head;
  });

  const gates = new Map<string, Semaphore.Semaphore>();
  const appendExposedCommands = Effect.fn('ActorChain.appendExposedCommands')(
    function* (input: { sourceKey: SOURCE; commands: readonly COMMAND[] }) {
      const { sourceKey, commands } = input;
      const rows = yield* decodeActorPublications({
        commandSchema,
        expectedClaims,
        commands,
        toRow,
      });
      const first = rows[0]!.ownerIndex;
      const { ownerVersion, actorVersion } = yield* load({ sourceKey });
      const version = { ownerVersion, actorVersion };
      const id = JSON.stringify([ownerVersion, actorVersion]);
      const gate = gates.get(id) ?? Semaphore.makeUnsafe(1);
      gates.set(id, gate);
      yield* Effect.gen(function* () {
        const head = readHead(sourceKey)!;
        if (first <= head.initialIndex || first > head.ownerIndex + 1) {
          return yield* makeZerospinError('exposed-command-index-gap');
        }
        const fresh = rows.filter(row => row.ownerIndex > head.ownerIndex);
        yield* validateResolutions({ db, version, rows: fresh });
        let covered = 0;
        const through = Math.min(head.ownerIndex, rows.at(-1)!.ownerIndex);
        while (first + covered <= through) {
          const existing = yield* page({
            sourceKey,
            head,
            after: first + covered - 1,
            through,
            limit: rows.length - covered,
          });
          for (const command of existing) {
            if (!isEqual(toRow(command), rows[covered])) {
              return yield* makeZerospinError('exposed-command-conflict');
            }
            covered++;
          }
        }
        if (covered === rows.length) return;
        // The owning Chain issues monotonic UUIDv7 command IDs. The local
        // tip therefore rules out reuse even after an older range moves.
        let previousId =
          head.ownerIndex === head.initialIndex
            ? undefined
            : readActorRow(db, version, head.ownerIndex)?.id;
        if (head.ownerIndex !== head.initialIndex && previousId === undefined) {
          return yield* makeZerospinError('projection-history-command-missing');
        }
        for (const row of fresh) {
          if (previousId !== undefined && row.id <= previousId) {
            return yield* makeZerospinError('exposed-command-conflict');
          }
          previousId = row.id;
        }
        const archivedThrough = yield* relocate({ sourceKey, head });
        yield* retain(db, version, fresh, archivedThrough).pipe(
          commitWithRecovery,
        );
      }).pipe(gate.withPermits(1));
    },
  );

  const readExposedCommands = Effect.fn('ActorChain.readExposedCommands')(
    function* (input: {
      sourceKey: SOURCE;
      afterIndex: number;
      throughIndex: number;
      limit: number;
    }) {
      const { sourceKey, afterIndex, throughIndex, limit } = input;
      const head = yield* load({ sourceKey });
      if (
        !Number.isSafeInteger(afterIndex) ||
        !Number.isSafeInteger(throughIndex) ||
        afterIndex < head.initialIndex ||
        throughIndex < afterIndex ||
        throughIndex > head.ownerIndex ||
        !Number.isInteger(limit) ||
        limit < 1 ||
        limit > maxPublicationPageSize
      ) {
        return yield* makeZerospinError('session-replay-cursor-invalid');
      }
      const { commands, include } = publicationPage<COMMAND>();
      while (
        afterIndex + commands.length < throughIndex &&
        commands.length < limit
      ) {
        const next = yield* page({
          sourceKey,
          head: readHead(sourceKey)!,
          after: afterIndex + commands.length,
          through: throughIndex,
          limit: limit - commands.length,
        });
        for (const command of next) {
          if (!include(command)) return commands;
        }
      }
      return commands;
    },
  );

  const getCheckpoint = Effect.fn('ActorChain.getCheckpoint')(
    function* (input: { sourceKey: SOURCE; index: number }) {
      const { sourceKey, index } = input;
      const head = yield* load({ sourceKey });
      if (
        !Number.isSafeInteger(index) ||
        index < head.initialIndex ||
        index > head.ownerIndex
      ) {
        return yield* makeZerospinError(
          'projection-history-checkpoint-invalid',
        );
      }
      if (index === head.initialIndex) {
        return {
          ownerIndex: index,
          dispositionChainHash: head.initialDispositionChainHash,
        };
      }
      const commands = yield* page({
        sourceKey,
        head: readHead(sourceKey)!,
        after: index - 1,
        through: index,
        limit: 1,
      });
      return {
        ownerIndex: index,
        dispositionChainHash: toRow(commands[0]!).dispositionChainHash,
      };
    },
  );

  type IBound = IResolutionOwner & { sourceKey: SOURCE; throughIndex: number };
  const getResolvedThrough = Effect.fn('ActorChain.getResolvedThrough')(
    function* (input: IBound) {
      const { sourceKey, nodeId, sessionName, throughIndex } = input;
      const head = yield* load({ sourceKey });
      if (
        !Number.isSafeInteger(throughIndex) ||
        throughIndex < head.initialIndex ||
        throughIndex > head.ownerIndex ||
        typeof nodeId !== 'string' ||
        !nodeId ||
        typeof sessionName !== 'string' ||
        !sessionName
      ) {
        return yield* makeZerospinError('node-recovery-checkpoint-invalid');
      }
      return yield* resolvedThrough({
        db,
        version: head,
        owner: input,
        throughIndex,
      });
    },
  );

  const readResolutions = Effect.fn('ActorChain.readResolutions')(function* (
    input: IBound & { afterPushIndex: number; limit: number },
  ) {
    const {
      sourceKey,
      throughIndex,
      afterPushIndex,
      limit,
      nodeId,
      sessionName,
    } = input;
    const resolved = yield* getResolvedThrough(input);
    if (
      !Number.isSafeInteger(afterPushIndex) ||
      afterPushIndex < 0 ||
      afterPushIndex > resolved ||
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > maxPublicationPageSize
    ) {
      return yield* makeZerospinError('session-replay-cursor-invalid');
    }
    const positions = missingPositions({
      db,
      version: readHead(sourceKey)!,
      owner: input,
      afterPushIndex,
      throughIndex,
      limit,
    });
    const { commands, include } = publicationPage<COMMAND>();
    for (const { ownerIndex } of positions) {
      const rows = yield* page({
        sourceKey,
        head: readHead(sourceKey)!,
        after: ownerIndex - 1,
        through: ownerIndex,
        limit: 1,
      });
      const command = rows[0]!;
      const resolution = toRow(command).commandResolution;
      if (
        !resolution ||
        resolution.nodeId !== nodeId ||
        resolution.sessionName !== sessionName ||
        resolution.pushIndex !== afterPushIndex + commands.length + 1
      ) {
        return yield* makeZerospinError('node-outcome-gap');
      }
      if (!include(command)) break;
    }
    return commands;
  });

  // Session page reads have no Node binding. Only socket delivery may include a resolution.
  const readBrowserPage = Effect.fn('ActorChain.readBrowserPage')(
    function* (input: {
      sourceKey: SOURCE;
      afterIndex: number;
      modelNames: readonly string[];
    }) {
      const { sourceKey, afterIndex, modelNames } = input;
      if (!Schema.is(Schema.Array(Schema.NonEmptyString))(modelNames)) {
        return yield* makeZerospinError('actor-capability-mismatch');
      }
      const { ownerIndex, dispositionChainHash } = yield* load({ sourceKey });
      const page = yield* readExposedCommands({
        sourceKey,
        afterIndex,
        throughIndex: ownerIndex,
        limit: maxPublicationPageSize,
      });
      const visible = ({ modelName }: { modelName: string }) =>
        modelNames.includes(modelName);
      const commands = page.map(command => {
        const { ownerIndex, id, commandName, dispositionChainHash, delta } =
          toRow(command);
        return {
          ownerIndex,
          id,
          commandName,
          dispositionChainHash,
          failure: null,
          delta: {
            upserted: delta.upserted.filter(visible),
            deleted: delta.deleted.filter(visible),
          },
        };
      });
      return { ownerIndex, dispositionChainHash, commands };
    },
  );

  return {
    readBrowserPage,
    initializeCheckpoint,
    readHead,
    appendExposedCommands,
    readExposedCommands,
    getCheckpoint,
    getResolvedThrough,
    readResolutions,
  };
}
