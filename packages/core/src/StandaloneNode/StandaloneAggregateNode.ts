import { makeZerospinError } from '@zerospin/error';
import {
  and,
  desc,
  eq,
  gt,
  isNotNull,
  isNull,
  lt,
  not,
  sql,
} from 'drizzle-orm';
import type { SqliteRemoteDatabase } from 'drizzle-orm/sqlite-proxy';
import * as Effect from 'effect/Effect';
import { isEqual } from 'es-toolkit';

import type { IAggregateNodeSnapshot } from '../AggregateNode/AggregateNode.ts';
import { AggregateNodeStorage } from '../AggregateNode/AggregateNodeStorage.ts';
import { hasAggregateNodeCheckpoint } from '../AggregateNode/hasAggregateNodeCheckpoint.ts';
import { makeAggregateNodeSessions } from '../AggregateNode/makeAggregateNodeSessions.ts';
import { readAggregateNodeIndexes } from '../AggregateNode/readAggregateNodeIndexes.ts';
import { readAggregateNodeMetadata } from '../AggregateNode/readAggregateNodeMetadata.ts';
import { readAggregateNodeOutcomeIndex } from '../AggregateNode/readAggregateNodeOutcomeIndex.ts';
import {
  readAggregateFinalCommand,
  readAggregateNodeCommand,
} from '../AggregateNode/readAggregateNodeRecord.ts';
import { retainAggregateFinalTx } from '../AggregateNode/retainAggregateFinalTx.ts';
import { publishedAggregateNodeTables as nodeTables } from '../AggregateNode/storage/publishedAggregateNodeTables.ts';
import type {
  IAggregateNodeBaseline,
  IAggregateNodeCommand,
  IAggregateNodeDefinition,
} from '../AggregateNode/types.ts';
import type {
  IActorDelta,
  IAggregateExposedCommand,
  IAggregateSessionDefinition,
} from '../aggregateSession/types.ts';
import type { IHistoryRequest } from '../commandHistory/CommandHistorySchema.ts';
import type { ICommandHistoryEntry } from '../commandHistory/types.ts';
import { makeNodeCommandId } from '../contracts/commandIds.ts';
import { decodeCommandOutcomeColumns } from '../contracts/commandOutcomeColumns.ts';
import { resolveContractResult } from '../contracts/resultCodec.ts';
import { sameSessionIdentity } from '../identity/sameSessionIdentity.ts';
import { encodeNodeFailure } from '../Node/encodeNodeFailure.ts';
import { hasNodeCommandFinal } from '../Node/hasNodeCommandFinal.ts';
import { historySubmission } from '../Node/historySubmission.ts';
import { makeNodeSqlGate, nodeWriteRefusal } from '../Node/makeNodeSqlGate.ts';
import { nodeCommandIdSql } from '../Node/nodeCommandIdSql.ts';
import type {
  IAggregateNodeStream,
  INodePublication,
  INodeStatus,
  INodeSubscriber,
} from '../Node/types.ts';

import type { makeStandaloneContractReads } from './makeStandaloneContractReads.ts';
import { standaloneCommandOutcomes } from './standaloneCommandOutcomes.ts';

type IProgress = Pick<
  IAggregateNodeSnapshot,
  'metadata' | 'outcomeIndex' | 'pushIndex' | 'nodeIndex'
>;

/** One local execution authority. Only committed rows and command evidence cross the subscription. */
export class StandaloneAggregateNode {
  private readonly gate;
  private readonly storage;
  private readonly subscriptions;
  private progress: IProgress | undefined;
  private persistenceFailure: unknown = null;
  private readsCurrent = false;
  readonly execution;
  readonly close;
  readonly prepareReset;

  constructor(
    readonly db: SqliteRemoteDatabase,
    readonly definition: IAggregateNodeDefinition,
    sessionDefinition: IAggregateSessionDefinition,
    private readonly binding: {
      storageKey: string;
      withContractReads: ReturnType<typeof makeStandaloneContractReads>;
      validate(command: IAggregateNodeCommand): Promise<void>;
    },
    private readonly committedReads?: {
      replace(resources: IAggregateNodeSnapshot['resources']): void;
      apply(delta: IActorDelta): void;
      close(): void;
    },
  ) {
    this.execution = {
      db,
      sessionDefinition,
      aggregateId: definition.identity.aggregateId,
      withContractReads: binding.withContractReads,
    };
    this.storage = new AggregateNodeStorage(
      db,
      definition,
      sessionDefinition,
      binding.storageKey,
    );
    this.gate = makeNodeSqlGate(db, cause => {
      this.persistenceFailure = cause;
      if (this.progress) this.publish(this.progress);
    });
    this.subscriptions = makeAggregateNodeSessions({
      gate: this.gate,
      storage: this.storage,
      capture: requests => this.readSnapshot(requests),
      blockedWork: () => this.status().blockedWork,
      standalone: binding,
      closeReads: () => committedReads?.close(),
    });
    this.close = this.subscriptions.close;
    this.prepareReset = this.subscriptions.prepareReset;
  }

  initialize() {
    return this.storage.initializeFixed(this.gate);
  }

  async initializeBaseline(baseline: IAggregateNodeBaseline) {
    await this.gate.run(() =>
      this.gate.transaction(() => this.storage.initializeBaselineTx(baseline)),
    );
  }

  private status(): INodeStatus {
    const failed = this.persistenceFailure !== null;
    return {
      localAvailability: failed ? 'failed' : 'available',
      authentication: 'remembered',
      synchronization: 'offline',
      blockedWork: failed,
      admissionRejection: null,
      failure: failed
        ? encodeNodeFailure('node-persistence-failed', this.persistenceFailure)
        : null,
    };
  }

  private publish(
    next: IProgress,
    evidence: INodePublication<IAggregateNodeStream>['evidence'] = [],
    delta: IActorDelta = { upserted: [], deleted: [] },
  ) {
    const previous = this.progress;
    if (!previous) return;
    this.progress = next;
    this.subscriptions.publish({
      ...next,
      afterNodeIndex: previous.nodeIndex,
      identity: this.definition.identity,
      state: this.status(),
      delta,
      evidence,
    });
  }

  /** A document can have several local identities. Check the attaching identity
   * before counting a result toward its page or exposing a retained submission. */
  readHistory(props: {
    expectedNodeId: string;
    claims: Readonly<Record<string, unknown>>;
    page?: IHistoryRequest;
  }) {
    const { expectedNodeId, claims, page } = props;
    return this.gate.run(async () => {
      const { nodeId } = await readAggregateNodeMetadata(this.db, nodeTables);
      if (nodeId !== expectedNodeId) {
        throw makeZerospinError('standalone-capability-stale');
      }
      const commands: ICommandHistoryEntry[] = [];
      const journal = nodeTables.commands;
      const outcomes = standaloneCommandOutcomes;
      let before = page?.beforeActorCommandIndex;
      for (;;) {
        const rows = await this.db
          .select({ original: journal, execution: outcomes })
          .from(journal)
          .leftJoin(outcomes, eq(journal.pushIndex, outcomes.pushIndex))
          .where(
            and(
              isNotNull(journal.pushIndex),
              page === undefined
                ? isNull(outcomes.aggregateIndex)
                : before === undefined
                  ? isNotNull(outcomes.aggregateIndex)
                  : lt(outcomes.aggregateIndex, before),
            ),
          )
          .orderBy(desc(page ? outcomes.aggregateIndex : journal.pushIndex))
          .limit(page ? 100 : -1);
        for (const { original, execution } of rows) {
          const command = readAggregateNodeCommand(
            original,
            nodeId,
            this.definition,
            true,
          );
          if (!sameSessionIdentity(command.claims, claims)) continue;
          if (page && commands.length === page.limit) {
            return { commands, hasOlder: true };
          }
          const outcome = execution && decodeCommandOutcomeColumns(execution);
          commands.push({
            ...historySubmission(command, null),
            aggregateVersion: command.aggregateVersion,
            aggregateIndex: execution?.aggregateIndex ?? null,
            outcome: outcome && { phase: 'execution', ...outcome },
          });
        }
        if (!page || rows.length < 100) return { commands, hasOlder: false };
        before = rows.at(-1)?.execution?.aggregateIndex;
      }
    });
  }

  readMetadata() {
    return this.gate.run(() => readAggregateNodeMetadata(this.db, nodeTables));
  }

  snapshot(input: { pendingCommands?: readonly IAggregateNodeCommand[] } = {}) {
    return this.gate.run(() =>
      this.gate.transaction(() => this.readSnapshot(input.pendingCommands)),
    );
  }

  private async readSnapshot(
    pending: readonly IAggregateNodeCommand[] = [],
  ): Promise<IAggregateNodeSnapshot> {
    const metadata = await readAggregateNodeMetadata(this.db, nodeTables);
    const indexes = await readAggregateNodeIndexes(this.db, nodeTables);
    const outcomeIndex = await readAggregateNodeOutcomeIndex(
      this.db,
      nodeTables,
      metadata.nodeId,
    );
    const commandCoverage = await this.storage.readCommandCoverage(
      pending,
      metadata,
      indexes.nodeIndex,
    );
    const resources = await this.storage.readAuthoritativeResources();
    this.progress = { metadata, ...indexes, outcomeIndex };
    if (
      this.committedReads &&
      !this.readsCurrent &&
      hasAggregateNodeCheckpoint(metadata)
    ) {
      this.committedReads.replace(resources);
      this.readsCurrent = true;
    }
    return {
      ...this.progress,
      identity: this.definition.identity,
      state: this.status(),
      resources,
      commandCoverage,
    };
  }

  subscribe(
    subscriber: INodeSubscriber<IAggregateNodeStream>,
    attaching?: AbortSignal,
  ) {
    return this.subscriptions.subscribe(subscriber, attaching);
  }

  accept(
    input: IAggregateNodeCommand,
    expectedNodeId?: string,
    assertCurrent: () => void = () => {},
  ) {
    return this.subscriptions.retain(
      input,
      expectedNodeId,
      assertCurrent,
      () => this.progress,
      (evidence, appended) => {
        const { nodeIndex, pushIndex } = evidence.original;
        if (this.progress) {
          this.publish(
            appended
              ? { ...this.progress, nodeIndex, pushIndex }
              : this.progress,
            [evidence],
          );
        }
      },
    );
  }

  async setPushPaused(
    pushPaused: boolean,
    expectedNodeId?: string,
  ): Promise<void> {
    const check = this.subscriptions.guardMutation();
    await this.gate.run(async () => {
      await this.gate.transaction(async () => {
        check();
        const metadata = await readAggregateNodeMetadata(this.db, nodeTables);
        if (
          expectedNodeId !== undefined &&
          metadata.nodeId !== expectedNodeId
        ) {
          throw makeZerospinError('standalone-capability-stale');
        }
        await this.db.update(nodeTables.metadata).set({ pushPaused });
      });
      if (this.progress) {
        this.publish({
          ...this.progress,
          metadata: { ...this.progress.metadata, pushPaused },
        });
      }
    });
  }

  /*
   * 1. Select the oldest unresolved original under the bound producer's SQL gate.
   * 2. Commit its writes, resolution and checkpoint in the same transaction.
   * 3. Publish the committed delta even if the synchronous read copy needs rebuilding.
   */
  async executeNext(
    execute: (
      command: Extract<IAggregateNodeCommand, { nodeId: string }> & {
        id: `cmd_${string}`;
      },
      checkpoint: IAggregateNodeSnapshot['metadata'] & {
        aggregateIndex: number;
        dispositionChainHash: string;
      },
    ) => Promise<IAggregateExposedCommand>,
    input: { manual?: boolean; expectedNodeId?: string } = {},
  ): Promise<boolean> {
    return this.gate.run(async () => {
      // 1 — A stale manual control must never bypass pause on the replacement Node.
      const final = await this.gate.transaction(
        async () => {
          const metadata = await readAggregateNodeMetadata(this.db, nodeTables);
          if (
            input.expectedNodeId !== undefined &&
            metadata.nodeId !== input.expectedNodeId
          ) {
            throw makeZerospinError('standalone-capability-stale');
          }
          if (!hasAggregateNodeCheckpoint(metadata)) {
            throw makeZerospinError('node-storage-incomplete');
          }
          if (!input.manual && metadata.pushPaused) return null;
          const journal = nodeTables.commands;
          const [row] = await this.db
            .select()
            .from(journal)
            .where(
              and(
                gt(journal.pushIndex, this.progress?.outcomeIndex ?? 0),
                not(
                  hasNodeCommandFinal({
                    originalIdExpression: nodeCommandIdSql(
                      metadata.nodeId,
                      journal,
                    ),
                    journal,
                    finalIndex: journal.aggregateIndex,
                  }),
                ),
              ),
            )
            .orderBy(journal.pushIndex)
            .limit(1);
          if (!row) return null;
          const original = readAggregateNodeCommand(
            row,
            metadata.nodeId,
            this.definition,
            true,
          );
          if (this.committedReads && !this.readsCurrent) {
            this.committedReads.replace(
              await this.storage.readAuthoritativeResources(),
            );
            this.readsCurrent = true;
          }

          // 2 — Retain the final without applying the executor’s writes a second time.
          const command = await execute(
            {
              ...original,
              id: makeNodeCommandId(metadata.nodeId, original.pushIndex),
            },
            metadata,
          );
          const retained = await retainAggregateFinalTx({
            nodeTables,
            db: this.db,
            sessionDefinition: this.execution.sessionDefinition,
            tables: this.storage.tables,
            command: { ...command, pushIndex: original.pushIndex },
            definition: this.definition,
            applyDelta: false,
            standalone: true,
          });
          if (!retained?.evidence || !retained.delta) {
            throw makeZerospinError('node-command-final-missing');
          }
          return {
            evidence: retained.evidence,
            delta: retained.delta,
            progress: {
              metadata: await readAggregateNodeMetadata(this.db, nodeTables),
              ...(await readAggregateNodeIndexes(this.db, nodeTables)),
              outcomeIndex: await readAggregateNodeOutcomeIndex(
                this.db,
                nodeTables,
                metadata.nodeId,
                this.progress?.outcomeIndex,
              ),
            },
          };
        },
        input.manual ? nodeWriteRefusal : undefined,
      );

      // 3 — A failed cache update cannot invalidate or repeat the durable execution.
      if (!final) return false;
      this.persistenceFailure = null;
      if (this.committedReads) {
        try {
          this.committedReads.apply(final.delta);
        } catch {
          this.readsCurrent = false;
        }
      }
      this.publish(final.progress, [final.evidence], final.delta);
      return true;
    });
  }

  /** Prove the retained standalone partition without traversing a damaged checkpoint. */
  async assertStandaloneRecoveryIdentity(): Promise<void> {
    await this.gate.run(async () => {
      this.assertStandaloneIdentity(
        await this.db.select().from(nodeTables.metadata),
      );
    });
  }

  /** Audit retained originals and finals during attachment, independently of browser interests. */
  async assertStandaloneRetainedCommands(): Promise<void> {
    await this.gate.run(() =>
      this.gate.transaction(async () => {
        const metadata = await readAggregateNodeMetadata(this.db, nodeTables);
        const rows = await this.db.select().from(nodeTables.commands);
        const originals = new Map<
          number,
          ReturnType<typeof readAggregateNodeCommand>
        >();
        const finals = new Map<number, IAggregateExposedCommand>();
        for (const row of rows) {
          if (row.pushIndex !== null) {
            const original = readAggregateNodeCommand(
              row,
              metadata.nodeId,
              this.definition,
              true,
            );
            await this.binding.validate(original);
            originals.set(original.pushIndex, original);
          } else {
            const final = readAggregateFinalCommand(row, metadata.nodeId);
            finals.set(final.aggregateIndex, final);
          }
        }
        const outcomes = await this.db.select().from(standaloneCommandOutcomes);
        // Pending originals have no selected final. Every final and outcome
        // must agree on the Aggregate position and belong to the same original.
        if (outcomes.length !== finals.size) {
          throw makeZerospinError('node-command-outcome-invalid');
        }
        for (const row of outcomes) {
          const original = originals.get(row.pushIndex);
          const final = finals.get(row.aggregateIndex);
          if (!original || !final || final.id !== original.id) {
            throw makeZerospinError('node-command-outcome-invalid');
          }
          try {
            const outcome = decodeCommandOutcomeColumns(row);
            if (
              !outcome ||
              !isEqual(
                final.failure,
                outcome._tag === 'Failure' ? outcome.failure : null,
              )
            ) {
              throw makeZerospinError('node-command-outcome-invalid');
            }
            if (outcome._tag === 'Success') {
              const contract =
                this.execution.sessionDefinition.contracts[
                  original.commandName
                ];
              Effect.runSync(
                resolveContractResult(contract!, {
                  commandName: original.commandName,
                  contractVersion: original.contractVersion,
                  result: outcome.success,
                }),
              );
            }
          } catch {
            throw makeZerospinError('node-command-outcome-invalid');
          }
        }
      }),
    );
  }

  private assertStandaloneIdentity(
    rows: readonly (typeof nodeTables.metadata.$inferSelect)[],
  ) {
    for (const retained of rows) {
      if (
        retained.aggregateId !== this.definition.identity.aggregateId ||
        retained.sessionKey !== this.binding.storageKey
      ) {
        throw makeZerospinError('standalone-storage-identity-mismatch');
      }
    }
  }

  /** Retire the producer only if the entire replacement, including its seed, commits. */
  async reset(baseline: IAggregateNodeBaseline) {
    await this.gate.run(async () => {
      await this.gate.transaction(async () => {
        const rows = await this.db.select().from(nodeTables.metadata);
        this.assertStandaloneIdentity(rows);
        await this.db.run(sql`PRAGMA defer_foreign_keys = ON`);
        await this.db.delete(standaloneCommandOutcomes);
        await this.db.delete(nodeTables.commands);
        for (const table of Object.values(this.storage.tables)) {
          await this.db.delete(table);
        }
        await this.db.delete(nodeTables.metadata);
        await this.storage.insertProducer(
          this.binding.storageKey,
          rows[0]?.pushPaused,
        );
        await this.storage.initializeBaselineTx(baseline);
      }, nodeWriteRefusal);
      this.progress = undefined;
      this.readsCurrent = false;
      this.persistenceFailure = null;
    });
  }
}
