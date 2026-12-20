import {
  makeZerospinError,
  type IZerospinErrorJson,
  type PublicFailureSchema,
} from '@zerospin/error';
import {
  makeAbbreviationIdSchema,
  makeIdFromAbbreviation,
  makeShapeCodecs,
} from '@zerospin/shapes';
import { and, eq, gt, isNotNull, isNull, not, sql } from 'drizzle-orm';
import type { SqliteRemoteDatabase } from 'drizzle-orm/sqlite-proxy';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { mapValues } from 'es-toolkit';

import type {
  IAggregateExposedCommand,
  IAggregateSessionDefinition,
} from '../aggregateSession/types.ts';
import { makeNodeCommandId } from '../contracts/commandIds.ts';
import { compileSqliteTableDefinition } from '../drizzle/definition/compileSqliteTableDefinition.ts';
import type { IEncodedResourceShape } from '../models/types.ts';
import { assertSameNodeCommand } from '../Node/assertSameNodeCommand.ts';
import { bindNodeCommandIdTx } from '../Node/bindNodeCommandIdTx.ts';
import { encodeNodeFailure } from '../Node/encodeNodeFailure.ts';
import { hasNodeCommandFinal } from '../Node/hasNodeCommandFinal.ts';
import type { INodeOptimisticView } from '../Node/makeNodeOptimisticView.ts';
import { makeNodePublisher } from '../Node/makeNodePublisher.ts';
import { makeNodeResourceTables } from '../Node/makeNodeResourceTables.ts';
import { makeNodeSqlGate, nodeWriteRefusal } from '../Node/makeNodeSqlGate.ts';
import { makeNodeSubscriptions } from '../Node/makeNodeSubscriptions.ts';
import type { INodeRetention } from '../Node/NodeCommandCoverage.ts';
import { nodeCommandIdSql } from '../Node/nodeCommandIdSql.ts';
import type { INodePushAdmission } from '../Node/NodePushAdmissionSchema.ts';
import { nodeStorageUpgradeError } from '../Node/nodeStorageUpgradeError.ts';
import {
  connectedReadDeclarations,
  readBaselineResolvedThrough,
  rebuildConnectedReadTablesTx,
  retainConnectedReadBaselineTx,
} from '../Node/rebuildConnectedReadTables.ts';
import {
  makeEncodedRowFromResource,
  makeResourceFromEncodedRow,
} from '../Node/resourceEnvelope.ts';
import { sessionKey } from '../Node/sessionKey.ts';
import { sessionSubmissionKey } from '../Node/sessionSubmissionKey.ts';
import type {
  IAggregateNodeStream,
  INodeStatus,
  INodeSubscriber,
} from '../Node/types.ts';
import type { IStandaloneModelView } from '../StandaloneNode/makeStandaloneModelView.ts';
import { coreAbbreviations } from '../utils/coreAbbreviations.ts';
import { NanoIdFactory } from '../utils/NanoIdFactory.ts';

import { acceptAggregateOriginalTx } from './acceptAggregateOriginalTx.ts';
import type { AggregateNodeCommandCoverageSchema } from './AggregateNodeCommandSchema.ts';
import { aggregateNodeDatabase } from './aggregateNodeDatabase.ts';
import {
  aggregateNodeTables,
  type aggregateNodeCommands,
  type aggregateNodeMetadata,
  type IAggregateNodeTables,
} from './aggregateNodeTables.ts';
import { hasAggregateNodeCheckpoint } from './hasAggregateNodeCheckpoint.ts';
import { readAggregateNodeIndexes } from './readAggregateNodeIndexes.ts';
import { readAggregateNodeMetadata } from './readAggregateNodeMetadata.ts';
import { readAggregateNodeOutcomeIndex } from './readAggregateNodeOutcomeIndex.ts';
import {
  readAggregateFinalCommand,
  readAggregateNodeCommand,
} from './readAggregateNodeRecord.ts';
import { retainAggregateFinalTx } from './retainAggregateFinalTx.ts';
import { publishedAggregateNodeTables } from './storage/publishedAggregateNodeTables.ts';
import type {
  IAggregateNodeBaseline,
  IAggregateNodeCommand,
  IAggregateNodeDefinition,
} from './types.ts';

export type IAggregateNodeCommandRow =
  typeof aggregateNodeCommands.$inferSelect;
export type IAggregateNodeSnapshot = Readonly<{
  identity: IAggregateNodeDefinition['identity'];
  state: INodeStatus;
  metadata: typeof aggregateNodeMetadata.$inferSelect;
  nodeIndex: number;
  pushIndex: number;
  outcomeIndex: number;
  resources: readonly IEncodedResourceShape[];
  commandCoverage: readonly (typeof AggregateNodeCommandCoverageSchema.Type)[];
}>;
export type IAggregateNodeState = INodeStatus &
  Readonly<{
    nodeId: string;
    nodeIndex: number;
    pushIndex: number;
    admittedThroughPushIndex: number;
    outcomeIndex: number;
    pushPaused: boolean;
  }>;
/** Owns immutable aggregate command records, resources, and delivery progress. */
export class AggregateNode {
  private readonly gate;
  private readonly subscriptions;
  private readonly publisher;
  private closing: Promise<void> | undefined;
  private readonly tables;
  private readonly readTableDefinitions;
  private persistenceFailure: unknown = null;
  private connected = false;
  private connectedRecoveryHandler: ((failure: unknown) => boolean) | undefined;
  private resetInProgress = false;
  private mutationGeneration = 0;
  private modelCheckpoint:
    | { nodeId: string; dispositionChainHash: string }
    | undefined;
  private checkpointConflict: unknown = null;
  private authenticationRejected = false;
  private authenticationState = 'remembered';
  private suspended = false;
  private synchronization = 'offline';
  private connectionFailure: IZerospinErrorJson | null = null;
  private admissionRejection: {
    sessionId: string;
    sessionIndex: number;
    commandName: string;
    failure: typeof PublicFailureSchema.Type;
  } | null = null;

  private get nodeTables(): IAggregateNodeTables {
    return this.connected ? aggregateNodeTables : publishedAggregateNodeTables;
  }

  constructor(
    readonly db: SqliteRemoteDatabase,
    readonly definition: IAggregateNodeDefinition,
    private readonly optimisticView:
      | INodeOptimisticView<Extract<IAggregateNodeCommand, { nodeId: string }>>
      | IStandaloneModelView,
    private readonly sessionDefinition: IAggregateSessionDefinition,
    private readonly standalone?: {
      storageKey: string;
      validate(command: IAggregateNodeCommand): Promise<void>;
    },
  ) {
    this.tables = makeNodeResourceTables(sessionDefinition.models);
    this.readTableDefinitions = Object.values(this.tables).map(table =>
      compileSqliteTableDefinition(table),
    );
    this.gate = makeNodeSqlGate(db, cause => {
      this.persistenceFailure = cause;
      if (!this.deferConnectedRecovery(cause)) this.publisher.publish();
    });
    this.subscriptions = makeNodeSubscriptions<IAggregateNodeStream>({
      gate: this.gate,
      capture: requests =>
        this.gate.transaction(() => this.readSnapshot(requests)),
    });
    this.publisher = makeNodePublisher<IAggregateNodeStream>({
      identity: this.definition.identity,
      state: () => this.status(),
      subscriptions: this.subscriptions,
      deferRecovery: cause => this.deferConnectedRecovery(cause),
    });
  }

  /** Fence synchronously, cancel remote waits, then join admitted SQL before storage closes. */
  close(): Promise<void> {
    if (this.closing !== undefined) return this.closing;
    this.gate.preventNewWork();
    this.subscriptions.cancel();
    this.closing = (async () => {
      try {
        await this.subscriptions.drainLocalTasks();
      } finally {
        try {
          await this.gate.drain();
        } finally {
          this.optimisticView.close();
        }
      }
    })();
    return this.closing;
  }

  async initializeConnectedStorage(
    create = true,
    readBaseline?: IAggregateNodeBaseline,
  ): Promise<{ created: boolean }> {
    if (this.standalone !== undefined) {
      throw makeZerospinError('standalone-capability-stale');
    }
    this.connected = true;
    return this.gate
      .run(async () => {
        const retainedSessionKey = await sessionKey(this.definition.identity);
        connectedReadDeclarations(
          this.readTableDefinitions,
          this.sessionDefinition.models,
        );
        const opened = await aggregateNodeDatabase.initializeSchema(this.db, {
          transaction: this.gate.transaction,
          create,
          readTables: this.readTableDefinitions,
          verifyBinding: async () => {
            // These binding columns identify the file before a pending step changes any other column.
            const bindings = await this.db.all<{
              sessionKey: string;
              aggregateId: string;
            }>(sql`SELECT sessionKey, aggregateId FROM nodeMetadata LIMIT 2`);
            const [stored] = bindings;
            if (
              bindings.length !== 1 ||
              !stored ||
              stored.sessionKey !== retainedSessionKey ||
              stored.aggregateId !== this.definition.identity.aggregateId
            ) {
              throw makeZerospinError('node-storage-identity-mismatch');
            }
          },
          initializeProducer: () => this.insertProducer(retainedSessionKey),
        });
        await this.gate.transaction(async () => {
          const metadata = await readAggregateNodeMetadata(
            this.db,
            this.nodeTables,
          );
          if (!create && !hasAggregateNodeCheckpoint(metadata)) {
            throw makeZerospinError('node-storage-incomplete');
          }
          await this.openConnectedReadTables(metadata, readBaseline);
        });
        return opened;
      })
      .catch(failure => {
        throw nodeStorageUpgradeError(failure);
      });
  }

  private clearConnectedRecoveryState() {
    this.persistenceFailure = null;
    this.publisher.reset();
    this.checkpointConflict = null;
    this.synchronization = 'offline';
    this.connectionFailure = null;
    this.admissionRejection = null;
  }

  async initialize(
    create = true,
    replacement?: IAggregateNodeBaseline,
  ): Promise<boolean> {
    return this.gate.run(async () => {
      const replaceStorage = replacement !== undefined;
      if (replaceStorage && this.standalone === undefined) {
        throw makeZerospinError('standalone-storage-reset-required');
      }
      const storedTables = await this.db.values<[string]>(
        sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`,
      );
      const retainedSessionKey =
        this.standalone?.storageKey ??
        (await sessionKey(this.definition.identity));
      if (replaceStorage) await this.db.run(sql`PRAGMA foreign_keys = OFF`);
      try {
        return await this.gate.transaction(async () => {
          const [version] = await this.db.values<[number]>(
            sql`PRAGMA user_version`,
          );
          const resources = this.readTableDefinitions;
          if (storedTables.length > 0) {
            if (version?.[0] !== 22) {
              throw makeZerospinError('node-storage-reset-required');
            }
            const metadata = await readAggregateNodeMetadata(
              this.db,
              this.nodeTables,
            );
            if (metadata.aggregateId !== this.definition.identity.aggregateId) {
              throw makeZerospinError(
                this.standalone === undefined
                  ? 'node-storage-identity-mismatch'
                  : 'standalone-storage-identity-mismatch',
              );
            }
            if (!replaceStorage) {
              if (metadata.sessionKey !== retainedSessionKey) {
                throw makeZerospinError(
                  this.standalone === undefined
                    ? 'node-storage-identity-mismatch'
                    : 'standalone-storage-identity-mismatch',
                );
              }
              if (!create && !hasAggregateNodeCheckpoint(metadata)) {
                throw makeZerospinError('node-storage-incomplete');
              }
              return false;
            }
          }
          if (!create) {
            throw makeZerospinError('node-storage-missing');
          }
          if (replaceStorage) {
            for (const [name] of storedTables) {
              await this.db.run(
                sql.raw(`DROP TABLE "${name.replaceAll('"', '""')}"`),
              );
            }
          }
          const currentTables = [
            publishedAggregateNodeTables.metadata,
            publishedAggregateNodeTables.commands,
          ].map(table => compileSqliteTableDefinition(table));
          for (const physicalDefinition of [...currentTables, ...resources]) {
            for (const statement of [
              physicalDefinition.createTable,
              ...physicalDefinition.indexes.map(index => index.sql),
            ]) {
              await this.db.run(sql.raw(statement));
            }
          }
          await this.insertProducer(retainedSessionKey);
          await this.db.run(sql`PRAGMA user_version = 22`);
          if (replacement !== undefined) {
            await this.initializeBaselineTx(replacement);
          }
          return true;
        });
      } finally {
        if (replaceStorage) await this.db.run(sql`PRAGMA foreign_keys = ON`);
      }
    });
  }

  static makeNodeId() {
    return Effect.runPromise(
      makeIdFromAbbreviation({
        abbreviation: coreAbbreviations.node,
      }).pipe(Effect.provide(NanoIdFactory)),
    );
  }

  private async insertProducer(retainedSessionKey: string) {
    await this.db.insert(this.nodeTables.metadata).values({
      nodeId: await AggregateNode.makeNodeId(),
      aggregateId: this.definition.identity.aggregateId,
      sessionKey: retainedSessionKey,
      admittedThroughPushIndex: 0,
      aggregateIndex: null,
      dispositionChainHash: null,
      pushPaused: false,
    });
  }

  private async openConnectedReadTables(
    metadata: typeof this.nodeTables.metadata.$inferSelect,
    fresh?: IAggregateNodeBaseline,
  ) {
    const restored = await rebuildConnectedReadTablesTx({
      db: this.db,
      tables: this.tables,
      models: this.sessionDefinition.models,
      definitions: this.readTableDefinitions,
      nodeId: metadata.nodeId,
      positionColumn: 'aggregateIndex',
      position: metadata.aggregateIndex,
      dispositionChainHash: metadata.dispositionChainHash,
      fresh:
        fresh === undefined
          ? undefined
          : { ...fresh, position: fresh.aggregateIndex },
      readOriginalProgress: async () => ({
        pushIndex: (await readAggregateNodeIndexes(this.db, this.nodeTables))
          .pushIndex,
        outcomeIndex: await readAggregateNodeOutcomeIndex(
          this.db,
          this.nodeTables,
          this.standalone && metadata.nodeId,
        ),
      }),
      readResources: () => this.readAuthoritativeResources(),
    });
    if (restored.position !== metadata.aggregateIndex) {
      await this.db.update(this.nodeTables.metadata).set({
        aggregateIndex: restored.position,
        dispositionChainHash: restored.dispositionChainHash,
      });
    }
  }

  private async retainReadBaseline(
    nodeId: string,
    baseline: IAggregateNodeBaseline,
  ) {
    if (!this.connected) return;
    const declarations = connectedReadDeclarations(
      this.readTableDefinitions,
      this.sessionDefinition.models,
    );
    await retainConnectedReadBaselineTx(this.db, nodeId, declarations, {
      ...baseline,
      position: baseline.aggregateIndex,
    });
  }

  /** A baseline is installed exactly once; reconnect always resumes committed commands. */
  async initializeBaseline(baseline: IAggregateNodeBaseline): Promise<void> {
    await this.gate.run(() =>
      this.gate.transaction(() => this.initializeBaselineTx(baseline)),
    );
  }

  private async initializeBaselineTx(
    baseline: IAggregateNodeBaseline,
  ): Promise<void> {
    await this.db.run(sql`PRAGMA defer_foreign_keys = ON`);
    const metadata = await readAggregateNodeMetadata(this.db, this.nodeTables);
    if (hasAggregateNodeCheckpoint(metadata)) {
      throw makeZerospinError({
        code: 'node-baseline-already-initialized',
      });
    }
    const indexes = await readAggregateNodeIndexes(this.db, this.nodeTables);
    if (
      indexes.nodeIndex !== 0 ||
      indexes.pushIndex !== 0 ||
      metadata.admittedThroughPushIndex !== 0 ||
      baseline.resolvedThrough !== 0 ||
      !Number.isSafeInteger(baseline.aggregateIndex) ||
      baseline.aggregateIndex < 0 ||
      !/^[a-f0-9]{64}$/u.test(baseline.dispositionChainHash)
    ) {
      throw makeZerospinError({ code: 'node-baseline-checkpoint-invalid' });
    }
    for (const resource of baseline.resources) {
      const table = this.tables[resource.modelName];
      const model = this.sessionDefinition.models[resource.modelName];
      if (
        table === undefined ||
        model === undefined ||
        resource.version !== model.version
      ) {
        throw makeZerospinError({ code: 'node-resource-model-invalid' });
      }
      await this.db
        .insert(table)
        .values(makeEncodedRowFromResource(resource, model));
    }
    await this.retainReadBaseline(metadata.nodeId, baseline);
    await this.db.update(this.nodeTables.metadata).set({
      aggregateIndex: baseline.aggregateIndex,
      dispositionChainHash: baseline.dispositionChainHash,
    });
  }

  snapshot(
    input: {
      pendingCommands?: readonly IAggregateNodeCommand[];
      authoritative?: boolean;
    } = {},
  ): Promise<IAggregateNodeSnapshot> {
    return this.gate.run(() =>
      this.gate.transaction(() =>
        this.readSnapshot(input.pendingCommands, input.authoritative),
      ),
    );
  }

  private async readSnapshot(
    pendingCommands: readonly IAggregateNodeCommand[] = [],
    authoritative = false,
  ): Promise<IAggregateNodeSnapshot> {
    try {
      if (
        new Set(pendingCommands.map(sessionSubmissionKey)).size !==
        pendingCommands.length
      ) {
        throw makeZerospinError('node-snapshot-pending-ids-invalid');
      }
      const metadata = await readAggregateNodeMetadata(
        this.db,
        this.nodeTables,
      );
      const indexes = await readAggregateNodeIndexes(this.db, this.nodeTables);
      const outcomeIndex = await readAggregateNodeOutcomeIndex(
        this.db,
        this.nodeTables,
        this.standalone && metadata.nodeId,
      );
      const commandCoverage = await this.readCommandCoverage(
        pendingCommands,
        metadata,
        indexes.nodeIndex,
      );
      const viewResources =
        authoritative || !hasAggregateNodeCheckpoint(metadata)
          ? await this.readAuthoritativeResources()
          : await this.readOptimisticResources({
              metadata,
              ...indexes,
              outcomeIndex,
            });
      return {
        identity: this.definition.identity,
        state: this.status(),
        metadata,
        ...indexes,
        outcomeIndex,
        resources: viewResources,
        commandCoverage,
      };
    } catch (error) {
      this.deferConnectedRecovery(error);
      throw error;
    }
  }

  private async readAuthoritativeResources(): Promise<IEncodedResourceShape[]> {
    const resources: IEncodedResourceShape[] = [];
    await Promise.all(
      Object.values(
        mapValues(this.tables, async (table, modelName) => {
          const model = this.sessionDefinition.models[modelName];
          if (model === undefined) {
            throw makeZerospinError({ code: 'node-resource-model-invalid' });
          }
          for (const resource of await this.db.select().from(table)) {
            if (typeof resource.id !== 'string') {
              throw makeZerospinError({ code: 'node-resource-invalid' });
            }
            resources.push(makeResourceFromEncodedRow(resource, model));
          }
        }),
      ),
    );
    return resources;
  }

  private async readCommandCoverage(
    pendingCommands: readonly IAggregateNodeCommand[],
    metadata: typeof this.nodeTables.metadata.$inferSelect,
    capturedNodeIndex: number,
  ): Promise<IAggregateNodeSnapshot['commandCoverage']> {
    const commandCoverage: IAggregateNodeSnapshot['commandCoverage'][number][] =
      [];
    for (const command of pendingCommands) {
      const [original] = await this.db
        .select()
        .from(this.nodeTables.commands)
        .where(
          and(
            isNotNull(this.nodeTables.commands.pushIndex),
            eq(this.nodeTables.commands.sessionId, command.sessionId),
            eq(this.nodeTables.commands.sessionIndex, command.sessionIndex),
          ),
        )
        .limit(1);
      if (original === undefined) {
        if (command.nodeId !== null) {
          throw makeZerospinError(
            'session-snapshot-acknowledged-command-missing',
          );
        }
        commandCoverage.push({
          sessionId: command.sessionId,
          sessionIndex: command.sessionIndex,
          pushIndex: null,
          commandName: command.commandName,
          nodeId: null,
          nodeIndex: null,
          resolution: null,
        });
        continue;
      }
      const retained = readAggregateNodeCommand(
        original,
        metadata.nodeId,
        this.definition,
        this.standalone !== undefined,
      );
      const { nodeId, nodeIndex, pushIndex } = retained;
      assertSameNodeCommand(retained, command);
      if (nodeIndex > capturedNodeIndex) {
        throw makeZerospinError('session-staged-coordinate-conflict');
      }
      commandCoverage.push({
        sessionId: command.sessionId,
        sessionIndex: command.sessionIndex,
        pushIndex,
        commandName: command.commandName,
        nodeId,
        nodeIndex,
        resolution: await this.readResolution(
          retained,
          metadata,
          capturedNodeIndex,
        ),
      });
    }
    return commandCoverage;
  }

  private async readResolution(
    original: Extract<IAggregateNodeCommand, { nodeId: string }>,
    metadata: IAggregateNodeSnapshot['metadata'],
    capturedNodeIndex?: number,
  ) {
    if (original.id === null) return null;
    const journal = this.nodeTables.commands;
    const [row] = await this.db
      .select()
      .from(journal)
      .where(
        and(eq(journal.id, original.id), isNotNull(journal.aggregateIndex)),
      )
      .limit(1);
    if (!row) return null;
    const exposed = readAggregateFinalCommand(row, metadata.nodeId);
    if (
      exposed.commandName !== original.commandName ||
      (capturedNodeIndex !== undefined &&
        exposed.nodeIndex > capturedNodeIndex) ||
      metadata.aggregateIndex === null ||
      exposed.aggregateIndex > metadata.aggregateIndex
    ) {
      throw makeZerospinError('session-snapshot-receipt-invalid');
    }
    const { id, commandName, aggregateIndex, failure } = exposed;
    return { id, commandName, aggregateIndex, failure };
  }

  /** Called under the SQL gate, including on reopen, reset and recovery after a committed write. */
  private async restoreStandaloneModels(
    view: IStandaloneModelView,
    nodeId: string,
    dispositionChainHash: string,
  ) {
    if (
      this.modelCheckpoint?.nodeId !== nodeId ||
      this.modelCheckpoint.dispositionChainHash !== dispositionChainHash
    ) {
      view.replaceBaseline(await this.readAuthoritativeResources());
      this.modelCheckpoint = { nodeId, dispositionChainHash };
    }
  }

  private async readOptimisticResources(
    progress: Pick<
      IAggregateNodeSnapshot,
      'nodeIndex' | 'pushIndex' | 'outcomeIndex'
    > & {
      metadata: IAggregateNodeSnapshot['metadata'] & {
        dispositionChainHash: string;
      };
    },
  ) {
    const { metadata, nodeIndex } = progress;
    const view = this.optimisticView;
    if (
      !('predict' in view) &&
      this.publisher.progress?.nodeIndex === nodeIndex &&
      this.publisher.progress.metadata.nodeId === metadata.nodeId &&
      this.publisher.progress.metadata.dispositionChainHash ===
        metadata.dispositionChainHash
    ) {
      return this.publisher.capture(progress, () => view.snapshot());
    }
    const unresolved = await this.db
      .select()
      .from(this.nodeTables.commands)
      .where(
        and(
          isNotNull(this.nodeTables.commands.pushIndex),
          !this.connected
            ? undefined
            : gt(
                this.nodeTables.commands.pushIndex,
                readBaselineResolvedThrough,
              ),
          not(
            hasNodeCommandFinal({
              ...(this.standalone && {
                originalIdExpression: nodeCommandIdSql(
                  metadata.nodeId,
                  this.nodeTables.commands,
                ),
              }),
              journal: this.nodeTables.commands,
              finalIndex: this.nodeTables.commands.aggregateIndex,
            }),
          ),
        ),
      )
      .orderBy(this.nodeTables.commands.nodeIndex);
    const commands = unresolved.map(row =>
      readAggregateNodeCommand(
        row,
        metadata.nodeId,
        this.definition,
        this.standalone !== undefined,
      ),
    );
    if ('predict' in view) {
      await this.restoreStandaloneModels(
        view,
        metadata.nodeId,
        metadata.dispositionChainHash,
      );
      return this.publisher.capture(progress, () => view.predict(commands));
    }
    const resources = await this.readAuthoritativeResources();
    return this.publisher.capture(progress, () => {
      view.rebuild(resources, commands);
      return view.snapshot();
    });
  }

  subscribe(
    subscriber: INodeSubscriber<IAggregateNodeStream>,
    attaching?: AbortSignal,
  ) {
    return this.subscriptions.subscribe(subscriber, attaching);
  }

  async accept(
    command: IAggregateNodeCommand,
    expectedNodeId?: string,
    assertCurrent: () => void = () => {},
  ): Promise<INodeRetention> {
    if (this.resetInProgress) throw makeZerospinError('node-staging-blocked');
    const generation = this.mutationGeneration;
    return this.gate.run(async () => {
      const { original, appended } = await this.gate.transaction(async () => {
        assertCurrent();
        if (this.resetInProgress || generation !== this.mutationGeneration) {
          throw makeZerospinError('outbox-source-replaced');
        }
        return acceptAggregateOriginalTx({
          nodeTables: this.nodeTables,
          db: this.db,
          definition: this.definition,
          command,
          blockedWork: () => this.status().blockedWork,
          ...(expectedNodeId === undefined ? {} : { expectedNodeId }),
          ...(this.standalone === undefined
            ? {}
            : { standalone: this.standalone }),
        });
      });
      const { sessionId, sessionIndex, nodeId, nodeIndex, pushIndex } =
        original;
      const view = this.optimisticView;
      if (this.publisher.progress && !('predict' in view)) {
        const resolution = appended
          ? null
          : await this.readResolution(
              original,
              this.publisher.progress.metadata,
              this.publisher.progress.nodeIndex,
            );
        this.publisher.retained(view, { original, resolution }, appended);
      }
      return { sessionId, sessionIndex, nodeId, nodeIndex, pushIndex };
    });
  }

  history(input: {
    afterNodeIndex: number;
    limit: number;
  }): Promise<readonly IAggregateNodeCommandRow[]> {
    this.gate.assertOpen();
    if (
      !Number.isSafeInteger(input.afterNodeIndex) ||
      input.afterNodeIndex < 0 ||
      !Number.isSafeInteger(input.limit) ||
      input.limit < 1 ||
      input.limit > 200
    ) {
      return Promise.reject(
        makeZerospinError({ code: 'node-history-page-invalid' }),
      );
    }
    return this.gate.run(() =>
      this.db
        .select()
        .from(this.nodeTables.commands)
        .where(gt(this.nodeTables.commands.nodeIndex, input.afterNodeIndex))
        .orderBy(this.nodeTables.commands.nodeIndex)
        .limit(input.limit),
    );
  }

  async setPushPaused(
    pushPaused: boolean,
    expectedNodeId?: string,
  ): Promise<void> {
    if (this.resetInProgress) throw makeZerospinError('node-staging-blocked');
    const generation = this.mutationGeneration;
    await this.gate.run(async () => {
      await this.gate.transaction(async () => {
        if (this.resetInProgress || generation !== this.mutationGeneration) {
          throw makeZerospinError('outbox-source-replaced');
        }
        const metadata = await readAggregateNodeMetadata(
          this.db,
          this.nodeTables,
        );
        if (
          expectedNodeId !== undefined &&
          metadata.nodeId !== expectedNodeId
        ) {
          throw makeZerospinError('standalone-capability-stale');
        }
        await this.db.update(this.nodeTables.metadata).set({ pushPaused });
      });
      if (this.publisher.progress) {
        this.publisher.publish({
          ...this.publisher.progress,
          metadata: { ...this.publisher.progress.metadata, pushPaused },
        });
      }
    });
  }

  nextPush(
    manual = false,
  ): Promise<Extract<IAggregateNodeCommand, { nodeId: string }> | null> {
    return this.gate.run(async () => {
      const metadata = await readAggregateNodeMetadata(
        this.db,
        this.nodeTables,
      );
      if (this.status().blockedWork) {
        throw makeZerospinError({ code: 'node-push-blocked' });
      }
      if (!manual && metadata.pushPaused) return null;
      const [row] = await this.db
        .select()
        .from(this.nodeTables.commands)
        .where(
          gt(
            this.nodeTables.commands.pushIndex,
            metadata.admittedThroughPushIndex,
          ),
        )
        .orderBy(this.nodeTables.commands.pushIndex)
        .limit(1);
      if (row === undefined) return null;
      return readAggregateNodeCommand(
        row,
        metadata.nodeId,
        this.definition,
        this.standalone !== undefined,
      );
    });
  }

  /** Socket resume and duplicate admission checks require only the two durable progress markers. */
  synchronizationProgress() {
    return this.gate.run(async () => {
      const metadata = await readAggregateNodeMetadata(
        this.db,
        this.nodeTables,
      );
      const outcomeIndex = await readAggregateNodeOutcomeIndex(
        this.db,
        this.nodeTables,
        this.standalone && metadata.nodeId,
        this.publisher.progress?.outcomeIndex,
      );
      return { metadata, outcomeIndex };
    });
  }

  async admitted(
    input: {
      admission: INodePushAdmission;
      pushIndex: number;
    },
    isCurrent: () => boolean = () => true,
  ): Promise<void> {
    this.gate.assertOpen();
    if (!Number.isSafeInteger(input.pushIndex) || input.pushIndex < 1) {
      throw makeZerospinError({ code: 'node-admission-result-invalid' });
    }
    await this.gate.run(async () => {
      const admission = await this.gate.transaction(async () => {
        if (!isCurrent()) return;
        const metadata = await readAggregateNodeMetadata(
          this.db,
          this.nodeTables,
        );
        const [row] = await this.db
          .select()
          .from(this.nodeTables.commands)
          .where(eq(this.nodeTables.commands.pushIndex, input.pushIndex));
        if (!isCurrent()) return;
        if (
          row === undefined ||
          input.pushIndex > metadata.admittedThroughPushIndex + 1 ||
          (input.admission._tag === 'Admitted' &&
            row.id !== null &&
            row.id !== input.admission.id)
        ) {
          throw makeZerospinError({ code: 'node-admission-conflict' });
        }
        let matched;
        if (input.admission._tag === 'Admitted' && row.id === null) {
          const id = input.admission.id;
          await bindNodeCommandIdTx({
            db: this.db,
            commands: this.nodeTables.commands,
            nodeIndex: row.nodeIndex,
            id,
            conflict: 'node-admission-conflict',
          });
          const original = readAggregateNodeCommand(
            { ...row, id },
            metadata.nodeId,
            this.definition,
          );
          const resolution = await this.readResolution(original, metadata);
          if (resolution) matched = { original, resolution };
        }
        if (input.pushIndex > metadata.admittedThroughPushIndex) {
          metadata.admittedThroughPushIndex = input.pushIndex;
          await this.db
            .update(this.nodeTables.metadata)
            .set({ admittedThroughPushIndex: input.pushIndex });
        } else if (!matched) {
          return;
        }
        const outcomeIndex = matched
          ? await readAggregateNodeOutcomeIndex(
              this.db,
              this.nodeTables,
              this.standalone && metadata.nodeId,
              this.publisher.progress?.outcomeIndex,
            )
          : this.publisher.progress?.outcomeIndex;
        return { metadata, matched, outcomeIndex };
      });
      const view = this.optimisticView;
      if (!admission || !this.publisher.progress || 'predict' in view) return;
      const { metadata, matched, outcomeIndex } = admission;
      const progress = {
        ...this.publisher.progress,
        metadata,
        outcomeIndex: outcomeIndex ?? this.publisher.progress.outcomeIndex,
      };
      // An admission ID can join an earlier selected final without appending another Node position.
      if (matched) {
        this.publisher.reconcile(view, {
          progress,
          deltas: [],
          evidence: [matched],
        });
      } else {
        this.publisher.publish(progress);
      }
    });
  }

  /** One transaction orders every selected final in the batch. Reconcile only after durable commit. */
  async receiveCommand(...commands: IAggregateExposedCommand[]): Promise<void> {
    await this.gate.run(async () => {
      if (this.checkpointConflict !== null) {
        throw makeZerospinError('node-synchronization-blocked');
      }
      const batch = await this.gate
        .transaction(async () => {
          const deltas = [];
          const evidence = [];
          let changed = false;
          for (const command of commands) {
            const retained = await retainAggregateFinalTx({
              nodeTables: this.nodeTables,
              db: this.db,
              definition: this.definition,
              models: this.sessionDefinition.models,
              tables: this.tables,
              command,
            });
            if (!retained) continue;
            changed = true;
            if (retained.delta) deltas.push(retained.delta);
            if (retained.evidence) evidence.push(retained.evidence);
          }
          if (!changed || !this.publisher.progress) return;
          const metadata = await readAggregateNodeMetadata(
            this.db,
            this.nodeTables,
          );
          const indexes = await readAggregateNodeIndexes(
            this.db,
            this.nodeTables,
          );
          const outcomeIndex = await readAggregateNodeOutcomeIndex(
            this.db,
            this.nodeTables,
            this.standalone && metadata.nodeId,
            this.publisher.progress.outcomeIndex,
          );
          return {
            deltas,
            evidence,
            progress: { metadata, ...indexes, outcomeIndex },
          };
        })
        .catch(error => {
          if (!this.gate.closed) {
            this.checkpointConflict = error;
            this.connectionState('blocked', error);
          }
          throw error;
        });
      const view = this.optimisticView;
      if (!batch || 'predict' in view) return;
      this.publisher.reconcile(view, batch);
    });
  }

  /*
   * Run one authoritative Standalone command under the Node's SQL gate.
   * 1. Validate the producer and select its oldest unresolved push.
   * 2. Execute against confirmed resources and retain the final atomically.
   * 3. Refresh the in-memory baseline and wake view subscribers.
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
    // 1 — A stale manual control must never bypass pause on the replacement Node.
    if (this.connected) throw makeZerospinError('standalone-capability-stale');
    return this.gate.run(async () => {
      const final = await this.gate.transaction(
        async () => {
          const metadata = await readAggregateNodeMetadata(
            this.db,
            this.nodeTables,
          );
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
          const [row] = await this.db
            .select()
            .from(this.nodeTables.commands)
            .where(
              and(
                isNotNull(this.nodeTables.commands.pushIndex),
                not(
                  hasNodeCommandFinal({
                    ...(this.standalone && {
                      originalIdExpression: nodeCommandIdSql(
                        metadata.nodeId,
                        this.nodeTables.commands,
                      ),
                    }),
                    journal: this.nodeTables.commands,
                    finalIndex: this.nodeTables.commands.aggregateIndex,
                  }),
                ),
              ),
            )
            .orderBy(this.nodeTables.commands.pushIndex)
            .limit(1);
          if (row === undefined) return null;
          const original = readAggregateNodeCommand(
            row,
            metadata.nodeId,
            this.definition,
            this.standalone !== undefined,
          );
          const view = this.optimisticView;
          if ('predict' in view) {
            await this.restoreStandaloneModels(
              view,
              metadata.nodeId,
              metadata.dispositionChainHash,
            );
          }

          // 2 — Standalone assigns its own ID. The executor already wrote the delta,
          // so retainAggregateFinalTx records history without applying it twice.
          const command = await execute(
            {
              ...original,
              id: makeNodeCommandId(metadata.nodeId, original.pushIndex),
            },
            metadata,
          );
          const retained = await retainAggregateFinalTx({
            nodeTables: this.nodeTables,
            db: this.db,
            models: this.sessionDefinition.models,
            tables: this.tables,
            command: { ...command, pushIndex: original.pushIndex },
            definition: this.definition,
            applyDelta: false,
            standalone: this.standalone !== undefined,
          });
          return retained ? { command, nodeId: metadata.nodeId } : null;
        },
        input.manual && 'predict' in this.optimisticView
          ? nodeWriteRefusal
          : undefined,
      );

      // 3 — A failed memory update after commit must not rerun the command.
      if (final === null) return false;
      const view = this.optimisticView;
      try {
        if ('predict' in view) {
          const { command, nodeId } = final;
          try {
            view.applyCommitted(command.delta);
            this.modelCheckpoint = {
              nodeId,
              dispositionChainHash: command.dispositionChainHash,
            };
          } catch {
            // The final is durable. Rehydrate before exposing or executing against the new checkpoint.
            this.modelCheckpoint = undefined;
            await this.restoreStandaloneModels(
              view,
              nodeId,
              command.dispositionChainHash,
            );
          }
        }
        this.persistenceFailure = null;
        return true;
      } finally {
        // Snapshot readers queue behind this gate and also verify the memory checkpoint.
        this.publisher.publish();
      }
    });
  }

  /** Connected reset acknowledgements run outside the Node SQL gate. */
  async prepareReset(
    signal?: AbortSignal,
    preservePending = false,
  ): Promise<(publishReplacement?: boolean) => Promise<void>> {
    this.gate.assertOpen();
    if (!this.resetInProgress) this.mutationGeneration += 1;
    this.resetInProgress = true;
    let release: () => void;
    try {
      release = await this.subscriptions.prepareReset(signal, preservePending);
    } catch (error) {
      this.resetInProgress = false;
      throw error;
    }
    let finished = false;
    return async (publishReplacement = false) => {
      if (finished) return;
      finished = true;
      try {
        if (publishReplacement) {
          if (signal?.aborted) throw makeZerospinError('node-tab-detached');
          await this.snapshot();
          if (signal?.aborted) throw makeZerospinError('node-tab-detached');
        }
      } finally {
        this.resetInProgress = false;
        release();
      }
    };
  }

  /** Prove the retained standalone partition without traversing a damaged checkpoint. */
  async assertStandaloneRecoveryIdentity(): Promise<void> {
    await this.gate.run(async () => {
      this.assertStandaloneIdentity(
        await this.db.select().from(this.nodeTables.metadata),
      );
    });
  }

  /** Audit retained originals and finals during attachment, independently of browser interests. */
  async assertStandaloneRetainedCommands(): Promise<void> {
    await this.gate.run(() =>
      this.gate.transaction(async () => {
        const metadata = await readAggregateNodeMetadata(
          this.db,
          this.nodeTables,
        );
        const rows = await this.db.select().from(this.nodeTables.commands);
        for (const row of rows) {
          if (row.pushIndex !== null) {
            readAggregateNodeCommand(
              row,
              metadata.nodeId,
              this.definition,
              this.standalone !== undefined,
            );
          } else {
            readAggregateFinalCommand(row, metadata.nodeId);
          }
        }
      }),
    );
  }

  private assertStandaloneIdentity(
    rows: readonly (typeof this.nodeTables.metadata.$inferSelect)[],
  ) {
    if (this.standalone === undefined) {
      throw makeZerospinError('standalone-capability-stale');
    }
    for (const retained of rows) {
      if (
        retained.aggregateId !== this.definition.identity.aggregateId ||
        retained.sessionKey !== this.standalone.storageKey
      ) {
        throw makeZerospinError('standalone-storage-identity-mismatch');
      }
    }
  }

  /** Standalone reset retains its existing capability restriction and pause setting. */
  async reset(baseline: IAggregateNodeBaseline): Promise<void> {
    this.gate.assertOpen();
    if (this.standalone === undefined) {
      throw makeZerospinError('standalone-capability-stale');
    }
    await this.replaceBaseline(baseline, false);
  }

  /** Connected owners claim local failures before delivery can publish a terminal state. */
  setConnectedRecoveryHandler(handler?: (failure: unknown) => boolean): void {
    this.connectedRecoveryHandler = handler;
  }

  /** Release a claimed failure hold when recovery cannot reach a replacement. */
  failConnectedRecovery(failure: unknown): void {
    this.resetInProgress = false;
    this.subscriptions.resume();
    this.connectionState('blocked', failure);
  }

  private deferConnectedRecovery(failure: unknown): boolean {
    if (this.connectedRecoveryHandler?.(failure) !== true) return false;
    if (!this.resetInProgress) this.mutationGeneration += 1;
    this.resetInProgress = true;
    this.subscriptions.suspend();
    return true;
  }

  /** Read producer identity without traversing damaged resources or derived projections. */
  async readConnectedRecoveryIdentity(): Promise<string> {
    if (this.standalone !== undefined) {
      throw makeZerospinError('standalone-capability-stale');
    }
    return this.gate.run(
      async () => (await this.readConnectedRecoveryMetadata()).nodeId,
    );
  }

  private async readConnectedRecoveryMetadata() {
    const [version] = await this.db.values<[number]>(sql`PRAGMA user_version`);
    if (!this.connected) {
      if (version?.[0] !== 22) {
        throw makeZerospinError('node-storage-reset-required');
      }
    } else {
      await aggregateNodeDatabase.assertCurrentSchema(this.db);
    }
    const rows = await this.db.select().from(this.nodeTables.metadata).limit(2);
    if (rows.length !== 1) throw makeZerospinError('node-metadata-ambiguous');
    const metadata = rows[0]!;
    if (typeof metadata.pushPaused !== 'boolean') {
      throw makeZerospinError('node-metadata-invalid');
    }
    if (
      metadata.aggregateId !== this.definition.identity.aggregateId ||
      metadata.sessionKey !== (await sessionKey(this.definition.identity))
    ) {
      throw makeZerospinError('node-storage-identity-mismatch');
    }
    Schema.decodeUnknownSync(makeAbbreviationIdSchema(coreAbbreviations.node))(
      metadata.nodeId,
    );
    return metadata;
  }

  /** Replace derived state while retaining every original producer allocation for authenticated replay. */
  async repairConnectedBaseline(
    baseline: IAggregateNodeBaseline,
    assertCurrent: () => void = () => {},
  ): Promise<void> {
    if (this.standalone !== undefined) {
      throw makeZerospinError('standalone-capability-stale');
    }
    await this.gate.run(async () => {
      assertCurrent();
      if (
        !Number.isSafeInteger(baseline.resolvedThrough) ||
        baseline.resolvedThrough < 0 ||
        !Number.isSafeInteger(baseline.aggregateIndex) ||
        baseline.aggregateIndex < 0 ||
        baseline.resolvedThrough > baseline.aggregateIndex ||
        !/^[a-f0-9]{64}$/u.test(baseline.dispositionChainHash)
      ) {
        throw makeZerospinError('node-baseline-checkpoint-invalid');
      }
      const resources = baseline.resources.map(resource => {
        const table = this.tables[resource.modelName];
        const model = this.sessionDefinition.models[resource.modelName];
        if (
          table === undefined ||
          model === undefined ||
          resource.version !== model.version
        ) {
          throw makeZerospinError('node-resource-model-invalid');
        }
        return { table, value: makeEncodedRowFromResource(resource, model) };
      });
      await this.gate.transaction(async () => {
        this.gate.assertOpen();
        assertCurrent();
        const metadata = await this.readConnectedRecoveryMetadata();
        const originals = await this.db
          .select()
          .from(this.nodeTables.commands)
          .where(isNotNull(this.nodeTables.commands.pushIndex))
          .orderBy(this.nodeTables.commands.pushIndex);
        let pushIndex = 0;
        let nodeIndex = 0;
        for (const row of originals) {
          const command = readAggregateNodeCommand(
            row,
            metadata.nodeId,
            this.definition,
          );
          if (
            command.pushIndex !== ++pushIndex ||
            command.nodeIndex <= nodeIndex
          ) {
            throw makeZerospinError('node-command-input-missing');
          }
          nodeIndex = command.nodeIndex;
          const contract =
            this.sessionDefinition.contracts[command.commandName];
          if (contract === undefined) {
            throw makeZerospinError('node-command-contract-mismatch');
          }
          Schema.decodeUnknownSync(
            Schema.fromJsonString(
              makeShapeCodecs(contract.payload).portableCompleteCodec,
            ),
            { onExcessProperty: 'error' },
          )(command.payload);
          if (
            (await sessionKey({
              ...this.definition.identity,
              claims: command.claims,
            })) !== metadata.sessionKey
          ) {
            throw makeZerospinError('node-command-identity-mismatch');
          }
        }
        if (
          !Number.isSafeInteger(metadata.admittedThroughPushIndex) ||
          metadata.admittedThroughPushIndex < 0 ||
          metadata.admittedThroughPushIndex > pushIndex ||
          baseline.resolvedThrough > pushIndex
        ) {
          throw makeZerospinError('node-command-input-missing');
        }
        await this.db.run(sql`PRAGMA defer_foreign_keys = ON`);
        // Finals are derived evidence; replay authenticates them again against the replacement checkpoint.
        await this.db
          .delete(this.nodeTables.commands)
          .where(isNull(this.nodeTables.commands.pushIndex));
        for (const table of Object.values(this.tables)) {
          await this.db.delete(table);
        }
        for (const { table, value } of resources) {
          await this.db.insert(table).values(value);
        }
        await this.retainReadBaseline(metadata.nodeId, baseline);
        await this.db.update(this.nodeTables.metadata).set({
          admittedThroughPushIndex: 0,
          aggregateIndex: baseline.aggregateIndex,
          dispositionChainHash: baseline.dispositionChainHash,
        });
        assertCurrent();
      });
      this.clearConnectedRecoveryState();
    });
  }

  /** The connected worker owns authenticated replacement and its acknowledged delivery pause. */
  async resetConnectedBaseline(
    baseline: IAggregateNodeBaseline,
    assertCurrent: () => void = () => {},
    registeredNodeId?: string,
  ): Promise<void> {
    this.gate.assertOpen();
    if (this.standalone !== undefined) {
      throw makeZerospinError('standalone-capability-stale');
    }
    await this.replaceBaseline(baseline, true, assertCurrent, registeredNodeId);
  }

  private async replaceBaseline(
    baseline: IAggregateNodeBaseline,
    connected: boolean,
    assertCurrent: () => void = () => {},
    registeredNodeId?: string,
  ): Promise<void> {
    await this.gate.run(async () => {
      assertCurrent();
      if (
        baseline.resolvedThrough !== 0 ||
        !Number.isSafeInteger(baseline.aggregateIndex) ||
        baseline.aggregateIndex < 0 ||
        !/^[a-f0-9]{64}$/u.test(baseline.dispositionChainHash)
      ) {
        throw makeZerospinError('node-baseline-checkpoint-invalid');
      }
      const resources = baseline.resources.map(resource => {
        const table = this.tables[resource.modelName];
        const model = this.sessionDefinition.models[resource.modelName];
        if (
          table === undefined ||
          model === undefined ||
          resource.version !== model.version
        ) {
          throw makeZerospinError('node-resource-model-invalid');
        }
        return {
          table,
          value: makeEncodedRowFromResource(resource, model),
        };
      });
      const nodeId = registeredNodeId ?? (await AggregateNode.makeNodeId());
      await this.gate.transaction(async () => {
        if (connected) this.gate.assertOpen();
        await this.db.run(sql`PRAGMA defer_foreign_keys = ON`);
        assertCurrent();
        const standaloneRows = connected
          ? undefined
          : await this.db.select().from(this.nodeTables.metadata);
        if (connected) {
          await readAggregateNodeMetadata(this.db, this.nodeTables);
        } else {
          this.assertStandaloneIdentity(standaloneRows ?? []);
        }
        await this.db.delete(this.nodeTables.commands);
        for (const table of Object.values(this.tables)) {
          await this.db.delete(table);
        }
        for (const { table, value } of resources) {
          await this.db.insert(table).values(value);
        }
        const checkpoint = {
          nodeId,
          admittedThroughPushIndex: 0,
          aggregateIndex: baseline.aggregateIndex,
          dispositionChainHash: baseline.dispositionChainHash,
        };
        if (connected) {
          await this.retainReadBaseline(nodeId, baseline);
          await this.db.update(this.nodeTables.metadata).set({
            ...checkpoint,
            pushPaused: false,
          });
        } else {
          if (this.standalone === undefined) {
            throw makeZerospinError('standalone-capability-stale');
          }
          await this.db.delete(this.nodeTables.metadata);
          await this.db.insert(this.nodeTables.metadata).values({
            ...checkpoint,
            aggregateId: this.definition.identity.aggregateId,
            sessionKey: this.standalone.storageKey,
            pushPaused: standaloneRows?.[0]?.pushPaused === true,
          });
        }
        assertCurrent();
      });
      this.persistenceFailure = null;
      this.publisher.reset();
      this.checkpointConflict = null;
      if (connected) {
        this.synchronization = 'offline';
        this.connectionFailure = null;
        this.admissionRejection = null;
      }
      if (!connected) {
        this.publisher.publish();
      }
    });
  }

  admissionRejected(rejection: {
    sessionId: string;
    sessionIndex: number;
    commandName: string;
    failure: typeof PublicFailureSchema.Type;
  }): void {
    this.gate.assertOpen();
    this.admissionRejection = rejection;
    this.connectionState('blocked', makeZerospinError(rejection.failure));
  }

  /** Explicit transport retry cannot clear storage, projection, identity or admission failures. */
  assertConnectionRetryable(): void {
    this.gate.assertOpen();
    const state = this.status();
    if (!state.blockedWork) return;
    if (
      state.localAvailability === 'available' &&
      this.checkpointConflict === null &&
      !this.authenticationRejected &&
      !this.suspended &&
      this.admissionRejection === null &&
      (this.connectionFailure?.code === 'node-subscription-closed' ||
        this.connectionFailure?.code === 'node-subscription-timeout')
    ) {
      return;
    }
    throw makeZerospinError(
      state.failure ?? {
        code: this.suspended
          ? 'node-signed-out'
          : this.authenticationRejected
            ? 'node-authentication-rejected'
            : 'node-synchronization-blocked',
      },
    );
  }

  /** Recheck after the prior socket attempt drains; retained SQLite facts stay untouched. */
  retryConnection(): void {
    this.assertConnectionRetryable();
    if (this.synchronization === 'blocked') this.connectionState('offline');
  }

  connectionState(state: string, failure?: unknown): void {
    if (this.gate.closed) return;
    if (state === 'online' && this.checkpointConflict === null) {
      this.admissionRejection = null;
    }
    if (state === 'authenticating') {
      this.authenticationState = 'authenticating';
    } else if (
      state === 'offline' &&
      this.authenticationState === 'authenticating'
    ) {
      this.authenticationState = 'unavailable';
    }
    this.synchronization = this.checkpointConflict === null ? state : 'blocked';
    this.connectionFailure =
      this.checkpointConflict !== null
        ? encodeNodeFailure(
            'node-synchronization-failed',
            this.checkpointConflict,
          )
        : failure === undefined
          ? null
          : encodeNodeFailure('node-synchronization-failed', failure);
    // A status change during capture must queue behind registration of the new lease.
    void this.gate.run(async () => this.publisher.publish());
  }

  status(): INodeStatus {
    return {
      localAvailability:
        this.persistenceFailure === null && this.publisher.failure === null
          ? 'available'
          : 'failed',
      authentication: this.suspended
        ? 'signed-out'
        : this.authenticationRejected
          ? 'rejected'
          : this.authenticationState,
      synchronization: this.synchronization,
      blockedWork:
        this.authenticationRejected ||
        this.suspended ||
        this.persistenceFailure !== null ||
        this.publisher.failure !== null ||
        this.synchronization === 'blocked',
      admissionRejection: this.admissionRejection,
      failure:
        this.persistenceFailure === null && this.publisher.failure === null
          ? this.connectionFailure
          : encodeNodeFailure(
              'node-persistence-failed',
              this.persistenceFailure ?? this.publisher.failure,
            ),
    };
  }

  async authenticated(
    identity: IAggregateNodeDefinition['identity'],
    current: () => boolean = () => true,
  ): Promise<void> {
    this.gate.assertOpen();
    if (
      (await sessionKey(identity)) !==
      (this.standalone?.storageKey ??
        (await sessionKey(this.definition.identity)))
    ) {
      throw makeZerospinError({
        code: 'node-authentication-identity-mismatch',
      });
    }
    await this.gate.run(async () => {
      if (!current()) {
        throw makeZerospinError({ code: 'node-authentication-cancelled' });
      }
      this.authenticationRejected = false;
      this.authenticationState = 'verified';
      this.suspended = false;
      this.publisher.publish();
    });
  }

  async rejectAuthentication(): Promise<void> {
    await this.gate.run(async () => {
      this.authenticationRejected = true;
      this.publisher.publish();
    });
  }

  async clearAuthentication(): Promise<void> {
    await this.gate.run(async () => {
      this.suspended = true;
      this.admissionRejection = null;
      this.publisher.publish();
    });
  }
}
