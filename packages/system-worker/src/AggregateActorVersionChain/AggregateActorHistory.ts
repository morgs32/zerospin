import { makeAggregateExposedCommand } from '@zerospin/core/aggregateSession/aggregateExposedCommandsTable';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import {
  ensureZerospinError,
  makeZerospinError,
  mapParseError,
  type IZerospinError,
  type IZerospinErrorJson,
} from '@zerospin/error';
import type { IRpcEnvelope } from '@zerospin/logger';
import { RpcTarget } from 'cloudflare:workers';
import { asc, eq, lte, sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import type * as ManagedRuntime from 'effect/ManagedRuntime';
import * as Schema from 'effect/Schema';
import { isEqual } from 'es-toolkit';

import { AggregateActorVersionArchive } from '../AggregateActorVersionArchive/AggregateActorVersionArchive.js';
import { genesisDispositionChainHash } from '../aggregateDispositionChainHash/aggregateDispositionChainHash.js';
import type { IAggregateProjectionKey } from '../aggregateProjection/resolveAggregateProjectionView.js';
import {
  AggregateExposedPublicationSchema,
  type IAggregateExposedPublication,
} from '../aggregateSessionChain/aggregateExposedPublication.js';
import { aggregateSessionChainDbConfig } from '../aggregateSessionChain/aggregateSessionChainDbConfig.js';
import {
  makeArchiveFanoutQueue,
  type IFanoutDelivery,
  type IFanoutDeliveryQueue,
} from '../makeFanoutQueue/makeFanoutQueue.js';
import type { IRecoveryRegistry } from '../makeRecoveryRegistry/makeRecoveryRegistry.js';
import { ImportedResourceCheckpointSchema } from '../resourceBranch/ImportedActorEnrollment.js';
import {
  makeWorkerRpcEnvelope,
  runWorkerInvocation,
} from '../runWorkerInvocation/runWorkerInvocation.js';

import {
  appendLocalAggregateActorPublications,
  readLocalAggregateActorPage,
  readLocalAggregateActorPublication,
  readLocalAggregateResolutionSummary,
  type IAggregateActorHistoryKey,
  type IAggregateActorPage,
  type IAggregateResolutionRequest,
  type IAggregateResolutionSummary,
} from './aggregateActorHistoryStorage.js';

type IAggregateActorHistoryError = IZerospinError | IZerospinErrorJson;
const {
  historyHead,
  archives,
  archiveFanoutSubscribers,
  exposedCommands,
  commandResolutions,
} = aggregateSessionChainDbConfig.schema;

class AggregateActorArchiveSubscriber extends RpcTarget {
  constructor(
    readonly deliver: (
      delivery: IFanoutDelivery<IAggregateExposedPublication>,
    ) => Promise<IRpcEnvelope<void, IZerospinErrorJson>>,
  ) {
    super();
  }

  [Symbol.dispose]() {
    // This source-local RPC capability owns no external resources.
  }

  receive(delivery: IFanoutDelivery<IAggregateExposedPublication>) {
    return this.deliver(delivery);
  }
}

/** Commit the first resumable position, the append head and the start of Archive delivery together. */
const initializeActorCheckpoint = makeTx(
  'AggregateActorHistory.initializeCheckpoint',
)(function* (tx: ITx, input: typeof ImportedResourceCheckpointSchema.Type) {
  const { caughtUpThrough, dispositionChainHash } =
    yield* Schema.decodeUnknownEffect(ImportedResourceCheckpointSchema)(input, {
      onExcessProperty: 'error',
    }).pipe(
      mapParseError({
        code: 'actor-initial-checkpoint-conflict',
        prefix: 'Invalid first actor checkpoint',
      }),
    );
  const { initialCheckpoint, historyHead, archives, archiveFanoutSubscribers } =
    aggregateSessionChainDbConfig.schema;
  const first = tx.select().from(initialCheckpoint).get();
  if (first !== undefined) {
    if (
      first.aggregateIndex !== caughtUpThrough ||
      first.dispositionChainHash !== dispositionChainHash
    ) {
      return yield* makeZerospinError('actor-initial-checkpoint-conflict');
    }
    return;
  }
  // A first checkpoint can only be installed into empty history. Preserve orphaned history for diagnosis.
  if (
    (caughtUpThrough === 0 &&
      dispositionChainHash !== genesisDispositionChainHash()) ||
    tx.select().from(historyHead).limit(1).get() !== undefined ||
    tx.select().from(archives).limit(1).get() !== undefined ||
    tx.select().from(archiveFanoutSubscribers).limit(1).get() !== undefined ||
    tx
      .select({ index: exposedCommands.aggregateIndex })
      .from(exposedCommands)
      .limit(1)
      .get() !== undefined
  ) {
    return yield* makeZerospinError('actor-initial-checkpoint-conflict');
  }
  const row = {
    singletonId: 1,
    aggregateIndex: caughtUpThrough,
    dispositionChainHash,
  };
  tx.insert(initialCheckpoint).values(row).run();
  tx.insert(historyHead).values(row).run();
  tx.insert(archives)
    .values({ firstAggregateIndex: caughtUpThrough + 1 })
    .run();
  tx.insert(archiveFanoutSubscribers)
    .values({ singletonId: 1, acknowledgedAggregateIndex: caughtUpThrough })
    .run();
});

/** Actor history owns archival and fixed-prefix reads; sockets retain only admission state. */
export class AggregateActorHistory {
  readonly #commitWithRecovery: IRecoveryRegistry['commitWithRecovery'];
  readonly db: IDb;
  readonly key: IAggregateActorHistoryKey;
  readonly archiveFanout: IFanoutDeliveryQueue<
    'archiveFanout',
    IAggregateExposedPublication,
    IAggregateActorHistoryError
  >;

  constructor(props: {
    db: IDb;
    key: IAggregateActorHistoryKey;
    recoveryRegistry: IRecoveryRegistry;
    managedRuntime: ManagedRuntime.ManagedRuntime<never, unknown>;
    background: (promise: Promise<unknown>) => void;
  }) {
    this.#commitWithRecovery = props.recoveryRegistry.commitWithRecovery;
    this.db = props.db;
    this.key = props.key;
    this.archiveFanout = makeArchiveFanoutQueue({
      RpcTarget,
      managedRuntime: props.managedRuntime,
      runInvocation: runWorkerInvocation,
      encodeRpcOutcome: makeWorkerRpcEnvelope,
      background: props.background,
      db: this.db,
      recoveryRegistry: props.recoveryRegistry,
      subscriberTable: archiveFanoutSubscribers,
      subscriberIdentityColumns: {
        singletonId: archiveFanoutSubscribers.singletonId,
      },
      subscriberIndexColumn:
        archiveFanoutSubscribers.acknowledgedAggregateIndex,
      readTip: () => this.readHead().aggregateIndex,
      readPage: page =>
        Effect.sync(() => {
          const head = this.readHead().aggregateIndex;
          if (page.afterIndex >= head || page.maxIndex === 0) {
            return { rows: [], lastIndex: head };
          }
          const range = this.#range(page.afterIndex + 1);
          const result = readLocalAggregateActorPage(
            this.db,
            {
              afterAggregateIndex: page.afterIndex,
              afterScannedIndex: page.afterIndex,
            },
            Math.min(head, page.maxIndex ?? head, range.lastAggregateIndex),
          );
          if (result.commands.length === 0) {
            throw makeZerospinError('projection-history-command-missing');
          }
          return {
            rows: result.commands.map(row => ({
              row,
              index: row.aggregateIndex,
            })),
            lastIndex: head,
          };
        }),
      // Only the Archive acknowledgement permits moving both halves of this
      // prefix out of local storage. A browser cursor says nothing about it.
      acknowledge: (tx, _identity, through) => {
        tx.delete(commandResolutions)
          .where(lte(commandResolutions.aggregateIndex, through))
          .run();
        tx.delete(exposedCommands)
          .where(lte(exposedCommands.aggregateIndex, through))
          .run();
      },
      openReceiver: () =>
        Effect.succeed(
          new AggregateActorArchiveSubscriber(delivery =>
            props.managedRuntime.runPromise(
              this.#deliver(delivery).pipe(effect =>
                makeWorkerRpcEnvelope(effect),
              ),
            ),
          ),
        ),
    });
  }

  initializeCheckpoint(
    checkpoint: typeof ImportedResourceCheckpointSchema.Type,
  ) {
    return initializeActorCheckpoint(this.db, checkpoint);
  }

  #firstCheckpoint() {
    return this.db
      .select()
      .from(aggregateSessionChainDbConfig.schema.initialCheckpoint)
      .get();
  }

  readHead() {
    const head = this.db
      .select()
      .from(historyHead)
      .where(eq(historyHead.singletonId, 1))
      .get();
    return {
      aggregateIndex: head?.aggregateIndex ?? 0,
      dispositionChainHash:
        head?.dispositionChainHash ?? genesisDispositionChainHash(),
    };
  }

  #archivedThrough() {
    return (
      this.db
        .select()
        .from(archiveFanoutSubscribers)
        .where(eq(archiveFanoutSubscribers.singletonId, 1))
        .get()?.acknowledgedAggregateIndex ?? 0
    );
  }

  #ranges() {
    const entries = this.db
      .select()
      .from(archives)
      .orderBy(asc(archives.firstAggregateIndex))
      .all();
    return entries.map((entry, index) => ({
      firstAggregateIndex: entry.firstAggregateIndex,
      lastAggregateIndex:
        entries[index + 1] === undefined
          ? Number.MAX_SAFE_INTEGER
          : entries[index + 1]!.firstAggregateIndex - 1,
    }));
  }

  #range(aggregateIndex: number) {
    const range = this.#ranges().find(
      entry =>
        entry.firstAggregateIndex <= aggregateIndex &&
        entry.lastAggregateIndex >= aggregateIndex,
    );
    if (range === undefined) {
      throw makeZerospinError('aggregate-actor-archive-directory-missing');
    }
    return range;
  }

  #archive(
    firstAggregateIndex: number,
  ): Effect.Effect<
    Pick<
      AggregateActorVersionArchive,
      | 'appendExposedCommands'
      | 'getExposedCommand'
      | 'getPage'
      | 'getResolutionSummary'
    >,
    Effect.Error<ReturnType<typeof AggregateActorVersionArchive.getRepo>>
  > {
    return AggregateActorVersionArchive.getRepo({
      key: { ...this.key, firstAggregateIndex },
    });
  }

  /*
   * The archive fanout cursor covers a page only after every participating
   * Archive has retained its public commands and private resolutions.
   *
   * 1. Send the portion in the current Archive range.
   * 2. On capacity refusal, establish the next range.
   * 3. Advance within the page after acknowledgement.
   */
  #deliver(
    delivery: IFanoutDelivery<IAggregateExposedPublication>,
  ): Effect.Effect<void, IAggregateActorHistoryError> {
    return Effect.gen({ self: this }, function* () {
      if (delivery.rows.length === 0) {
        return yield* makeZerospinError(
          'aggregate-actor-archive-delivery-empty',
        );
      }
      let remaining = delivery.rows;
      while (remaining.length > 0) {

        // 1 — A retry may already have recorded a split for this page.
        const first = remaining[0]!;
        const range = this.#range(first.aggregateIndex);
        const commands = remaining.filter(
          command => command.aggregateIndex <= range.lastAggregateIndex,
        );
        const archive = yield* this.#archive(range.firstAggregateIndex);
        const reply = yield* Effect.promise(() =>
          archive.appendExposedCommands({ sourceKey: this.key, commands }),
        );
        const result = yield* readRpcEnvelope(reply).pipe(Effect.result);
        if (result._tag === 'Failure') {
          if (result.failure.code !== 'aggregate-actor-version-archive-full') {
            return yield* Effect.fail(result.failure);
          }

          // 2 — Trust only a validated Archive head. Retry the same rows across the split.
          const { lastAggregateIndex } = yield* Schema.decodeUnknownEffect(
            Schema.Struct({
              lastAggregateIndex: Schema.Number.check(
                Schema.isInt(),
                Schema.isGreaterThanOrEqualTo(0),
              ),
            }),
          )(result.failure.extra).pipe(
            mapParseError({
              code: 'aggregate-actor-archive-capacity-invalid',
              prefix: 'Invalid full Archive head',
            }),
          );
          if (
            lastAggregateIndex < range.firstAggregateIndex ||
            lastAggregateIndex < first.aggregateIndex - 1 ||
            lastAggregateIndex >= Number.MAX_SAFE_INTEGER
          ) {
            return yield* makeZerospinError(
              'aggregate-actor-archive-capacity-unavailable',
            );
          }
          this.db.transaction(tx =>
            tx
              .insert(archives)
              .values({ firstAggregateIndex: lastAggregateIndex + 1 })
              .onConflictDoNothing()
              .run(),
          );
          continue;
        }

        // 3 — An interruption before the full page returns repeats its earlier pairs.
        remaining = remaining.slice(commands.length);
      }
    });
  }

  readPublication(
    aggregateIndex: number,
  ): Effect.Effect<
    IAggregateExposedPublication | null,
    IAggregateActorHistoryError
  > {
    return Effect.gen({ self: this }, function* () {
      if (aggregateIndex > this.readHead().aggregateIndex) return null;
      const local = readLocalAggregateActorPublication(this.db, aggregateIndex);
      if (local !== null) return local;
      if (aggregateIndex > this.#archivedThrough()) {
        return yield* makeZerospinError('projection-history-command-missing');
      }
      const range = this.#range(aggregateIndex);
      const archive = yield* this.#archive(range.firstAggregateIndex);
      const result = yield* Effect.promise(() =>
        archive.getExposedCommand({ aggregateIndex }),
      ).pipe(Effect.flatMap(readRpcEnvelope));
      if (result === null || result.aggregateIndex !== aggregateIndex) {
        return yield* makeZerospinError('projection-history-command-missing');
      }
      return result;
    });
  }

  getCheckpoint(aggregateIndex: number) {
    return Effect.gen({ self: this }, function* () {
      const first = this.#firstCheckpoint();
      if (first === undefined || aggregateIndex < first.aggregateIndex) {
        return yield* makeZerospinError(
          'projection-history-checkpoint-invalid',
        );
      }
      if (!Number.isSafeInteger(aggregateIndex) || aggregateIndex < 0) {
        return yield* makeZerospinError(
          'projection-history-checkpoint-invalid',
        );
      }
      if (aggregateIndex === first.aggregateIndex) {
        return {
          aggregateIndex,
          dispositionChainHash: first.dispositionChainHash,
        };
      }
      const command = yield* this.readPublication(aggregateIndex);
      if (command === null) {
        return yield* makeZerospinError(
          'projection-history-checkpoint-missing',
        );
      }
      return {
        aggregateIndex,
        dispositionChainHash: command.dispositionChainHash,
      };
    });
  }

  /** Capture local rows before awaiting Archives so pruning cannot move rows between both halves. */
  readExposedCommands(
    props: IAggregateActorPage,
  ): Effect.Effect<
    IAggregateExposedPublication[],
    IAggregateActorHistoryError
  > {
    return Effect.gen({ self: this }, function* () {
      const first = this.#firstCheckpoint();
      if (
        first === undefined ||
        (props.afterAggregateIndex ?? 0) < first.aggregateIndex
      ) {
        return yield* makeZerospinError('session-replay-cursor-invalid');
      }
      const { maximum, archivedThrough, ranges, local } = yield* Effect.try({
        try: () => {
          const head = this.readHead().aggregateIndex;
          const maximum = Math.min(props.throughAggregateIndex ?? head, head);
          const archivedThrough = this.#archivedThrough();
          const ranges = this.#ranges();
          const local = readLocalAggregateActorPage(
            this.db,
            {
              ...props,
              afterScannedIndex: Math.max(
                props.afterScannedIndex ?? 0,
                archivedThrough,
              ),
            },
            maximum,
          );
          return { maximum, archivedThrough, ranges, local };
        },
        catch: error =>
          ensureZerospinError({
            code: 'projection-history-read-failed',
            error,
          }),
      });
      const commands: IAggregateExposedPublication[] = [];
      let bytes = 0;
      const append = (rows: readonly IAggregateExposedPublication[]) => {
        for (const command of rows) {
          const size = new TextEncoder().encode(
            JSON.stringify(command),
          ).byteLength;
          if (
            commands.length >= Math.min(props.limit ?? 64, 64) ||
            (commands.length > 0 && bytes + size > 1024 * 1024)
          ) {
            return false;
          }
          commands.push(command);
          bytes += size;
        }
        return true;
      };
      let scannedThrough = Math.max(
        props.afterScannedIndex ?? 0,
        props.nodeId === undefined ? (props.afterAggregateIndex ?? 0) : 0,
      );
      for (const range of ranges) {
        const bound = Math.min(
          maximum,
          archivedThrough,
          range.lastAggregateIndex,
        );
        if (bound < range.firstAggregateIndex || scannedThrough >= bound) {
          continue;
        }
        scannedThrough = Math.max(
          scannedThrough,
          range.firstAggregateIndex - 1,
        );
        const archive = yield* this.#archive(range.firstAggregateIndex);
        while (scannedThrough < bound) {
          const page = yield* Effect.promise(() =>
            archive.getPage({
              afterAggregateIndex: props.afterAggregateIndex ?? 0,
              afterScannedIndex: scannedThrough,
              throughAggregateIndex: bound,
              limit: props.limit ?? 64,
              ...(props.nodeId === undefined ? {} : { nodeId: props.nodeId }),
              ...(props.afterPushIndex === undefined
                ? {}
                : { afterPushIndex: props.afterPushIndex }),
            }),
          ).pipe(Effect.flatMap(readRpcEnvelope));
          if (
            page.scannedThrough <= scannedThrough ||
            page.scannedThrough > bound
          ) {
            return yield* makeZerospinError('session-replay-gap');
          }
          if (!append(page.commands)) return commands;
          scannedThrough = page.scannedThrough;
          if (commands.length >= Math.min(props.limit ?? 64, 64)) {
            return commands;
          }
        }
      }
      append(local.commands);
      return commands;
    });
  }

  /*
   * Prove how many of this Node's pushes have results in the captured
   * Aggregate prefix. A public checkpoint alone cannot establish progress.
   *
   * 1. Check the requested bound and Actor release.
   * 2. Capture the local suffix before reading Archives.
   * 3. Prove ownership and continuity across all fragments.
   */
  getResolvedThrough(
    props: IAggregateResolutionRequest & {
      actorName: string;
      actorVersion: number;
    },
  ): Effect.Effect<number, IAggregateActorHistoryError> {
    return Effect.gen({ self: this }, function* () {

      // 1 — The import establishes the earliest resumable position.
      const first = this.#firstCheckpoint();
      if (
        !Number.isSafeInteger(props.throughAggregateIndex) ||
        first === undefined ||
        props.throughAggregateIndex < first.aggregateIndex
      ) {
        return yield* makeZerospinError('node-recovery-checkpoint-invalid');
      }
      if (
        props.actorName !== this.key.actorName ||
        props.actorVersion !== this.key.actorVersion
      ) {
        return yield* makeZerospinError('node-recovery-caller-mismatch');
      }
      const archivedThrough = this.#archivedThrough();
      const ranges = this.#ranges();

      // 2 — Pruning can move rows while Archive RPCs are outstanding.
      const local = readLocalAggregateResolutionSummary(
        this.db,
        props,
        archivedThrough,
      );
      const fragments: IAggregateResolutionSummary[] = [];
      for (const range of ranges) {
        const bound = Math.min(
          props.throughAggregateIndex,
          archivedThrough,
          range.lastAggregateIndex,
        );
        if (bound < range.firstAggregateIndex) continue;
        const archive = yield* this.#archive(range.firstAggregateIndex);
        fragments.push(
          yield* Effect.promise(() =>
            archive.getResolutionSummary({
              nodeId: props.nodeId,
              sessionName: props.sessionName,
              claims: props.claims,
              throughAggregateIndex: bound,
            }),
          ).pipe(Effect.flatMap(readRpcEnvelope)),
        );
      }

      // 3 — A maximum push index can hide duplicates, gaps or another session’s results.
      fragments.push(local);
      if (fragments.some(fragment => fragment.mismatches > 0)) {
        return yield* makeZerospinError('node-recovery-caller-mismatch');
      }
      let resolvedThrough = 0;
      for (const fragment of fragments) {
        if (fragment.count === 0) continue;
        if (
          fragment.count !== fragment.distinctCount ||
          fragment.minPushIndex !== resolvedThrough + 1 ||
          fragment.maxPushIndex - fragment.minPushIndex + 1 !== fragment.count
        ) {
          return yield* makeZerospinError('node-outcome-gap');
        }
        resolvedThrough = fragment.maxPushIndex;
      }
      return resolvedThrough;
    });
  }

  /*
   * Publish the bound projection's frozen output to Aggregate Actor history.
   * Only freshly retained positions are eligible for live delivery.
   *
   * 1. Validate the source and ordered publications.
   * 2. Append the contiguous suffix and its head together.
   * 3. Return only fresh broadcasts to AggregateSessionChain.
   */
  appendExposedCommands(props: {
    sourceKey: IAggregateProjectionKey;
    commands: readonly unknown[];
  }) {
    return Effect.gen({ self: this }, function* () {

      // 1 — A projection cannot publish before its first resumable checkpoint.
      if (
        this.db
          .select()
          .from(aggregateSessionChainDbConfig.schema.initialCheckpoint)
          .get() === undefined
      ) {
        return yield* makeZerospinError('actor-initial-checkpoint-missing');
      }
      if (!isEqual(props.sourceKey, this.key)) {
        return yield* makeZerospinError('projection-history-source-mismatch');
      }
      const commands = yield* Schema.decodeUnknownEffect(
        Schema.Array(Schema.toType(AggregateExposedPublicationSchema)),
      )(props.commands, { onExcessProperty: 'error' }).pipe(
        mapParseError({
          code: 'exposed-command-invalid',
          prefix: 'Invalid Actor publication',
        }),
      );
      let previous = 0;
      for (const command of commands) {
        if (command.aggregateIndex <= previous) {
          return yield* makeZerospinError('exposed-command-index-gap');
        }
        previous = command.aggregateIndex;
      }

      // 2 — Only unarchived rows count against capacity. Covered retries need no Archive read.
      const fresh = yield* Effect.try({
        try: () =>
          this.db.transaction(tx => {
            const head =
              tx
                .select()
                .from(historyHead)
                .where(eq(historyHead.singletonId, 1))
                .get()?.aggregateIndex ?? 0;
            // The bound projection Repo freezes publications; the logical head proves covered positions.
            const fresh = commands.filter(
              command => command.aggregateIndex > head,
            );
            if (fresh.length > 64) {
              throw makeZerospinError('exposed-command-batch-too-large');
            }
            const count =
              tx
                .select({ count: sql<number>`COUNT(*)` })
                .from(exposedCommands)
                .get()?.count ?? 0;
            if (count + fresh.length > 64) {
              throw makeZerospinError('exposed-command-archive-backlog-full');
            }
            appendLocalAggregateActorPublications(tx, fresh, head);
            const last = fresh.at(-1);
            if (last !== undefined) {
              tx.update(historyHead)
                .set({
                  aggregateIndex: last.aggregateIndex,
                  dispositionChainHash: last.dispositionChainHash,
                })
                .where(eq(historyHead.singletonId, 1))
                .run();
            }
            return fresh;
          }),
        catch: error =>
          ensureZerospinError({ code: 'exposed-command-append-failed', error }),
      }).pipe(this.#commitWithRecovery);

      // 3 — A lost acknowledgement must not trigger a second broadcast.
      return fresh.map(publication => ({
        output: makeAggregateExposedCommand({
          ...publication,
          failure: publication.commandResolution?.failure ?? null,
        }),
        commandResolution: publication.commandResolution,
      }));
    });
  }
}
