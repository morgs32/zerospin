import {
  makeZerospinError,
  mapParseError,
  type IZerospinErrorJson,
} from '@zerospin/error';
import {
  makeAbbreviationIdSchema,
  makeIdFromAbbreviation,
  makeShapeCodecs,
} from '@zerospin/shapes';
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
import * as Schema from 'effect/Schema';
import { mapValues } from 'es-toolkit';

import type { ICommandHistoryEntry } from '../commandHistory/types.ts';
import { compileSqliteTableDefinition } from '../drizzle/definition/compileSqliteTableDefinition.ts';
import type { IEncodedResourceShape } from '../models/types.ts';
import {
  readAdmissionRejection,
  retainAdmissionRejectionTx,
} from '../Node/admissionRejection.ts';
import { assertSameNodeCommand } from '../Node/assertSameNodeCommand.ts';
import { bindNodeCommandIdTx } from '../Node/bindNodeCommandIdTx.ts';
import { encodeNodeFailure } from '../Node/encodeNodeFailure.ts';
import { hasNodeCommandFinal } from '../Node/hasNodeCommandFinal.ts';
import {
  historyOriginals,
  historySubmission,
} from '../Node/historySubmission.ts';
import type { INodeOptimisticView } from '../Node/makeNodeOptimisticView.ts';
import { makeNodePublisher } from '../Node/makeNodePublisher.ts';
import { makeNodeResourceTables } from '../Node/makeNodeResourceTables.ts';
import { makeNodeSqlGate } from '../Node/makeNodeSqlGate.ts';
import { makeNodeSubscriptions } from '../Node/makeNodeSubscriptions.ts';
import type { INodeRetention } from '../Node/NodeCommandCoverage.ts';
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
  INodeStatus,
  INodeSubscriber,
  IServiceNodeStream,
} from '../Node/types.ts';
import { validateNodeStorageSchema } from '../Node/validateNodeStorageSchema.ts';
import type {
  IServiceExposedCommand,
  IServiceSessionDefinition,
} from '../serviceSession/types.ts';
import { coreAbbreviations } from '../utils/coreAbbreviations.ts';
import { NanoIdFactory } from '../utils/NanoIdFactory.ts';

import { acceptServiceOriginalTx } from './acceptServiceOriginalTx.ts';
import { hasServiceNodeCheckpoint } from './hasServiceNodeCheckpoint.ts';
import { readServiceNodeIndexes } from './readServiceNodeIndexes.ts';
import { readServiceNodeMetadata } from './readServiceNodeMetadata.ts';
import { readServiceNodeOutcomeIndex } from './readServiceNodeOutcomeIndex.ts';
import {
  readServiceFinalCommand,
  readServiceExecution,
  readServiceNodeCommand,
} from './readServiceNodeRecord.ts';
import { retainServiceFinalTx } from './retainServiceFinalTx.ts';
import {
  ServiceNodeCommandSchema,
  type ServiceNodeCommandCoverageSchema,
} from './ServiceNodeCommandSchema.ts';
import {
  serviceNodeDatabase,
  verifyServiceOutcomeUpgrade,
} from './serviceNodeDatabase.ts';
import {
  serviceNodeTables,
  type IServiceNodeTables,
  type serviceNodeCommands,
  type serviceNodeMetadata,
} from './serviceNodeTables.ts';
import type {
  IServiceNodeBaseline,
  IServiceNodeCommand,
  IServiceNodeDefinition,
} from './types.ts';

export type IServiceNodeCommandRow = typeof serviceNodeCommands.$inferSelect;
export type IServiceNodeSnapshot = Readonly<{
  identity: IServiceNodeDefinition['identity'];
  state: INodeStatus;
  metadata: typeof serviceNodeMetadata.$inferSelect;
  nodeIndex: number;
  pushIndex: number;
  outcomeIndex: number;
  resources: readonly IEncodedResourceShape[];
  commandCoverage: readonly (typeof ServiceNodeCommandCoverageSchema.Type)[];
}>;
export type IServiceNodeState = INodeStatus &
  Readonly<{
    nodeId: string;
    nodeIndex: number;
    pushIndex: number;
    admittedThroughPushIndex: number;
    outcomeIndex: number;
    pushPaused: boolean;
  }>;
/** Owns immutable service command records, resources, and delivery progress. */
export class ServiceNode {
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
  private checkpointConflict: unknown = null;
  private authenticationRejected = false;
  private authenticationState = 'remembered';
  private suspended = false;
  private synchronization = 'offline';
  private connectionFailure: IZerospinErrorJson | null = null;
  private admissionRejection: INodeStatus['admissionRejection'] = null;

  private readonly nodeTables: IServiceNodeTables = serviceNodeTables;

  constructor(
    readonly db: SqliteRemoteDatabase,
    readonly definition: IServiceNodeDefinition,
    private readonly optimisticView: INodeOptimisticView<
      Extract<IServiceNodeCommand, { nodeId: string }>
    >,
    private readonly sessionDefinition: IServiceSessionDefinition,
  ) {
    this.tables = makeNodeResourceTables(sessionDefinition);
    this.readTableDefinitions = Object.values(this.tables).map(table =>
      compileSqliteTableDefinition(table),
    );
    this.gate = makeNodeSqlGate(db, cause => {
      this.persistenceFailure = cause;
      if (!this.deferConnectedRecovery(cause)) this.publisher.publish();
    });
    this.subscriptions = makeNodeSubscriptions<IServiceNodeStream>({
      gate: this.gate,
      capture: requests =>
        this.gate.transaction(() => this.readSnapshot(requests)),
    });
    this.publisher = makeNodePublisher<IServiceNodeStream>({
      identity: this.definition.identity,
      state: () => this.status(),
      subscriptions: this.subscriptions,
      recover: () => this.gate.transaction(() => this.readSnapshot()),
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
    readBaseline?: IServiceNodeBaseline,
  ): Promise<{ created: boolean }> {
    this.connected = true;
    return this.gate
      .run(async () => {
        const retainedSessionKey = await sessionKey(this.definition.identity);
        connectedReadDeclarations(
          this.readTableDefinitions,
          this.sessionDefinition.models,
        );
        const opened = await serviceNodeDatabase.initializeSchema(this.db, {
          transaction: this.gate.transaction,
          create,
          readTables: this.readTableDefinitions,
          verifyBinding: async () => {
            // These binding columns identify the file before a pending step changes any other column.
            const bindings = await this.db.all<{ sessionKey: string }>(
              sql`SELECT sessionKey FROM nodeMetadata LIMIT 2`,
            );
            const [stored] = bindings;
            if (
              bindings.length !== 1 ||
              !stored ||
              stored.sessionKey !== retainedSessionKey
            ) {
              throw makeZerospinError('node-storage-identity-mismatch');
            }
            await verifyServiceOutcomeUpgrade(this.db);
          },
          initializeProducer: () => this.insertProducer(retainedSessionKey),
        });
        this.admissionRejection = await this.gate.transaction(async () => {
          const metadata = await readServiceNodeMetadata(
            this.db,
            this.nodeTables,
          );
          if (!create && !hasServiceNodeCheckpoint(metadata)) {
            throw makeZerospinError('node-storage-incomplete');
          }
          await this.openConnectedReadTables(metadata, readBaseline);
          return readAdmissionRejection(
            this.db,
            this.nodeTables.commands,
            metadata.admittedThroughPushIndex,
          );
        });
        if (this.admissionRejection) this.connectionState('blocked');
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
    this.synchronization = this.admissionRejection ? 'blocked' : 'offline';
    this.connectionFailure = null;
  }

  async initialize(create = true): Promise<boolean> {
    return this.gate.run(() =>
      this.gate.transaction(async () => {
        const [version] = await this.db.values<[number]>(
          sql`PRAGMA user_version`,
        );
        const tables = await this.db.all<{ name: string }>(
          sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`,
        );
        const resources = this.readTableDefinitions;
        const currentTables = [
          serviceNodeTables.metadata,
          serviceNodeTables.commands,
        ].map(table => compileSqliteTableDefinition(table));
        if (tables.length > 0) {
          if (version?.[0] !== 24) {
            throw makeZerospinError({ code: 'node-storage-reset-required' });
          }
          await validateNodeStorageSchema(this.db, [
            ...currentTables,
            ...resources,
          ]);
          const metadata = await readServiceNodeMetadata(
            this.db,
            this.nodeTables,
          );
          if (
            metadata.sessionKey !== (await sessionKey(this.definition.identity))
          ) {
            throw makeZerospinError({ code: 'node-storage-identity-mismatch' });
          }
          if (!create && !hasServiceNodeCheckpoint(metadata)) {
            throw makeZerospinError({ code: 'node-storage-incomplete' });
          }
          return false;
        }
        if (!create) throw makeZerospinError({ code: 'node-storage-missing' });
        for (const physicalDefinition of [...currentTables, ...resources]) {
          for (const statement of [
            physicalDefinition.createTable,
            ...physicalDefinition.indexes.map(index => index.sql),
          ]) {
            await this.db.run(sql.raw(statement));
          }
        }
        await this.insertProducer(await sessionKey(this.definition.identity));
        await this.db.run(sql`PRAGMA user_version = 24`);
        return true;
      }),
    );
  }

  private async insertProducer(retainedSessionKey: string) {
    await this.db.insert(this.nodeTables.metadata).values({
      nodeId: await Effect.runPromise(
        makeIdFromAbbreviation({
          abbreviation: coreAbbreviations.node,
        }).pipe(Effect.provide(NanoIdFactory)),
      ),
      sessionKey: retainedSessionKey,
      admittedThroughPushIndex: 0,
      serviceIndex: null,
      dispositionChainHash: null,
      pushPaused: false,
    });
  }

  private async openConnectedReadTables(
    metadata: typeof this.nodeTables.metadata.$inferSelect,
    fresh?: IServiceNodeBaseline,
  ) {
    const restored = await rebuildConnectedReadTablesTx({
      db: this.db,
      tables: this.tables,
      sessionDefinition: this.sessionDefinition,
      definitions: this.readTableDefinitions,
      nodeId: metadata.nodeId,
      positionColumn: 'serviceIndex',
      position: metadata.serviceIndex,
      dispositionChainHash: metadata.dispositionChainHash,
      fresh:
        fresh === undefined
          ? undefined
          : { ...fresh, position: fresh.serviceIndex },
      readOriginalProgress: async () => ({
        pushIndex: (await readServiceNodeIndexes(this.db, this.nodeTables))
          .pushIndex,
        outcomeIndex: await readServiceNodeOutcomeIndex(
          this.db,
          this.nodeTables,
        ),
      }),
      readResources: () => this.readAuthoritativeResources(),
    });
    if (restored.position !== metadata.serviceIndex) {
      await this.db.update(this.nodeTables.metadata).set({
        serviceIndex: restored.position,
        dispositionChainHash: restored.dispositionChainHash,
      });
    }
  }

  private async retainReadBaseline(
    nodeId: string,
    baseline: IServiceNodeBaseline,
  ) {
    if (!this.connected) return;
    const declarations = connectedReadDeclarations(
      this.readTableDefinitions,
      this.sessionDefinition.models,
    );
    await retainConnectedReadBaselineTx(this.db, nodeId, declarations, {
      ...baseline,
      position: baseline.serviceIndex,
    });
  }

  /** A baseline is installed exactly once; reconnect always resumes committed commands. */
  async initializeBaseline(baseline: IServiceNodeBaseline): Promise<void> {
    await this.gate.run(() =>
      this.gate.transaction(async () => {
        const metadata = await readServiceNodeMetadata(
          this.db,
          this.nodeTables,
        );
        if (hasServiceNodeCheckpoint(metadata)) {
          throw makeZerospinError({
            code: 'node-baseline-already-initialized',
          });
        }
        const indexes = await readServiceNodeIndexes(this.db, this.nodeTables);
        if (
          indexes.nodeIndex !== 0 ||
          indexes.pushIndex !== 0 ||
          metadata.admittedThroughPushIndex !== 0 ||
          baseline.resolvedThrough !== 0 ||
          !Number.isSafeInteger(baseline.serviceIndex) ||
          baseline.serviceIndex < 0 ||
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
          serviceIndex: baseline.serviceIndex,
          dispositionChainHash: baseline.dispositionChainHash,
        });
      }),
    );
  }

  snapshot(
    input: {
      pendingCommands?: readonly IServiceNodeCommand[];
      authoritative?: boolean;
    } = {},
  ): Promise<IServiceNodeSnapshot> {
    return this.gate.run(() =>
      this.gate.transaction(() =>
        this.readSnapshot(input.pendingCommands, input.authoritative),
      ),
    );
  }

  private async readSnapshot(
    pendingCommands: readonly IServiceNodeCommand[] = [],
    authoritative = false,
  ): Promise<IServiceNodeSnapshot> {
    try {
      if (
        new Set(pendingCommands.map(sessionSubmissionKey)).size !==
        pendingCommands.length
      ) {
        throw makeZerospinError('node-snapshot-pending-ids-invalid');
      }
      const metadata = await readServiceNodeMetadata(this.db, this.nodeTables);
      const indexes = await readServiceNodeIndexes(this.db, this.nodeTables);
      const outcomeIndex = await readServiceNodeOutcomeIndex(
        this.db,
        this.nodeTables,
      );
      const commandCoverage = await this.readCommandCoverage(
        pendingCommands,
        metadata,
        indexes.nodeIndex,
      );
      const viewResources =
        authoritative || !hasServiceNodeCheckpoint(metadata)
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
      if (error !== this.publisher.failure) this.deferConnectedRecovery(error);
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
    pendingCommands: readonly IServiceNodeCommand[],
    metadata: typeof this.nodeTables.metadata.$inferSelect,
    capturedNodeIndex: number,
  ): Promise<IServiceNodeSnapshot['commandCoverage']> {
    const commandCoverage: IServiceNodeSnapshot['commandCoverage'][number][] =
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
      const retained = readServiceNodeCommand(
        original,
        metadata.nodeId,
        this.definition,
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
    original: Extract<IServiceNodeCommand, { nodeId: string }>,
    metadata: IServiceNodeSnapshot['metadata'],
    capturedNodeIndex?: number,
  ) {
    if (original.id === null) return null;
    const journal = this.nodeTables.commands;
    const [row] = await this.db
      .select()
      .from(journal)
      .where(and(eq(journal.id, original.id), isNotNull(journal.serviceIndex)))
      .limit(1);
    if (!row) return null;
    const exposed = readServiceFinalCommand(row, metadata.nodeId);
    if (
      exposed.commandName !== original.commandName ||
      (capturedNodeIndex !== undefined &&
        exposed.nodeIndex > capturedNodeIndex) ||
      metadata.serviceIndex === null ||
      exposed.serviceIndex > metadata.serviceIndex
    ) {
      throw makeZerospinError('session-snapshot-receipt-invalid');
    }
    const { id, commandName, serviceIndex, failure } = exposed;
    return { id, commandName, serviceIndex, failure };
  }

  private async readOptimisticResources(
    progress: Pick<
      IServiceNodeSnapshot,
      'nodeIndex' | 'pushIndex' | 'outcomeIndex'
    > & {
      metadata: IServiceNodeSnapshot['metadata'] & {
        dispositionChainHash: string;
      };
    },
  ) {
    const { metadata } = progress;
    const view = this.optimisticView;
    if (this.publisher.covers(progress)) {
      return this.publisher.capture(progress, () => view.snapshot());
    }
    const unresolved = await this.readUnresolvedOriginals();
    const commands = unresolved.map(row =>
      readServiceNodeCommand(row, metadata.nodeId, this.definition),
    );
    const resources = await this.readAuthoritativeResources();
    return this.publisher.capture(progress, () => {
      view.rebuild(resources, commands);
      return view.snapshot();
    });
  }

  private readUnresolvedOriginals() {
    return this.db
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
              journal: this.nodeTables.commands,
              finalIndex: this.nodeTables.commands.serviceIndex,
            }),
          ),
        ),
      )
      .orderBy(this.nodeTables.commands.nodeIndex);
  }

  /** Local producer order survives offline reopen and selected-view replacement. */
  readSubmissions(page: {
    beforePushIndex?: number;
    limit: number;
  }): Promise<readonly (ICommandHistoryEntry & { pushIndex: number })[]> {
    return this.gate.run(async () => {
      if (this.suspended || this.authenticationRejected) return [];
      if (
        !Number.isSafeInteger(page.limit) ||
        page.limit < 1 ||
        page.limit > 100 ||
        (page.beforePushIndex !== undefined &&
          (!Number.isSafeInteger(page.beforePushIndex) ||
            page.beforePushIndex < 1))
      ) {
        throw makeZerospinError('node-command-input-missing');
      }
      const { nodeId } = await readServiceNodeMetadata(
        this.db,
        this.nodeTables,
      );
      const journal = this.nodeTables.commands;
      const rows = await this.db
        .select()
        .from(journal)
        .where(
          and(
            isNotNull(journal.pushIndex),
            page.beforePushIndex === undefined
              ? undefined
              : lt(journal.pushIndex, page.beforePushIndex),
          ),
        )
        .orderBy(desc(journal.pushIndex))
        .limit(page.limit);
      return rows.map(row => {
        const original = readServiceNodeCommand(row, nodeId, this.definition);
        const submission = historySubmission(original, row.failure);
        const outcome = readServiceExecution(row);
        return {
          ...submission,
          pushIndex: original.pushIndex,
          serviceVersion: this.definition.identity.serviceVersion,
          serviceIndex: row.executedServiceIndex,
          outcome: outcome
            ? { phase: 'execution' as const, ...outcome }
            : submission.outcome,
        };
      });
    });
  }

  readHistorySubmissions(page?: {
    ids: readonly string[];
    after?: number;
  }): Promise<readonly ICommandHistoryEntry[]> {
    return this.gate.run(async () => {
      if (this.suspended || this.authenticationRejected) return [];
      const { nodeId } = await readServiceNodeMetadata(
        this.db,
        this.nodeTables,
      );
      const journal = this.nodeTables.commands;
      const rows = page
        ? await this.db
            .select()
            .from(journal)
            .where(
              historyOriginals(this.db, journal, journal.serviceIndex, page),
            )
            .orderBy(journal.nodeIndex)
        : await this.readUnresolvedOriginals();
      return rows.reverse().map(row => {
        const original = readServiceNodeCommand(row, nodeId, this.definition);
        return {
          ...historySubmission(original, row.failure),
          serviceVersion: this.definition.identity.serviceVersion,
          serviceIndex: null,
        };
      });
    });
  }

  subscribe(
    subscriber: INodeSubscriber<IServiceNodeStream>,
    attaching?: AbortSignal,
  ) {
    return this.subscriptions.subscribe(subscriber, attaching);
  }

  async accept(
    input: IServiceNodeCommand,
    expectedNodeId?: string,
    assertCurrent: () => void = () => {},
  ): Promise<INodeRetention> {
    if (this.resetInProgress) throw makeZerospinError('node-staging-blocked');
    const command = Schema.decodeUnknownEffect(
      Schema.toType(ServiceNodeCommandSchema),
    )(input, { onExcessProperty: 'error' }).pipe(
      mapParseError({
        code: 'node-command-invalid',
        prefix: 'Invalid ServiceNode original',
      }),
      Effect.runSync,
    );
    const generation = this.mutationGeneration;
    return this.gate.run(async () => {
      const { original, appended } = await this.gate.transaction(async () => {
        assertCurrent();
        if (this.resetInProgress || generation !== this.mutationGeneration) {
          throw makeZerospinError('outbox-source-replaced');
        }
        return acceptServiceOriginalTx({
          nodeTables: this.nodeTables,
          db: this.db,
          definition: this.definition,
          command,
          release: this.sessionDefinition.contracts[command.commandName],
          blockedWork: () => this.status().blockedWork,
          ...(expectedNodeId === undefined ? {} : { expectedNodeId }),
        });
      });
      if (appended) this.subscriptions.trackOriginal(command);
      const { sessionId, sessionIndex, nodeId, nodeIndex, pushIndex } =
        original;
      const view = this.optimisticView;
      if (this.publisher.progress) {
        const resolution = appended
          ? null
          : await this.readResolution(
              original,
              this.publisher.progress.metadata,
              this.publisher.progress.nodeIndex,
            );
        await this.publisher.retained(view, { original, resolution }, appended);
      }
      return { sessionId, sessionIndex, nodeId, nodeIndex, pushIndex };
    });
  }

  history(input: {
    afterNodeIndex: number;
    limit: number;
  }): Promise<readonly IServiceNodeCommandRow[]> {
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

  async setPushPaused(pushPaused: boolean): Promise<void> {
    if (this.resetInProgress) throw makeZerospinError('node-staging-blocked');
    const generation = this.mutationGeneration;
    await this.gate.run(async () => {
      await this.gate.transaction(async () => {
        if (this.resetInProgress || generation !== this.mutationGeneration) {
          throw makeZerospinError('outbox-source-replaced');
        }
        await readServiceNodeMetadata(this.db, this.nodeTables);
        await this.db.update(this.nodeTables.metadata).set({ pushPaused });
      });
      this.publisher.setPushPaused(pushPaused);
    });
  }

  nextPush(
    manual = false,
  ): Promise<Extract<IServiceNodeCommand, { nodeId: string }> | null> {
    return this.gate.run(async () => {
      const metadata = await readServiceNodeMetadata(this.db, this.nodeTables);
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
      return row === undefined
        ? null
        : readServiceNodeCommand(row, metadata.nodeId, this.definition);
    });
  }

  /** Socket resume and duplicate admission checks require only the two durable progress markers. */
  synchronizationProgress() {
    return this.gate.run(async () => {
      const metadata = await readServiceNodeMetadata(this.db, this.nodeTables);
      const outcomeIndex = await readServiceNodeOutcomeIndex(
        this.db,
        this.nodeTables,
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
        const metadata = await readServiceNodeMetadata(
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
          row.failure !== null ||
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
          const original = readServiceNodeCommand(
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
          ? await readServiceNodeOutcomeIndex(
              this.db,
              this.nodeTables,
              this.publisher.progress?.outcomeIndex,
            )
          : this.publisher.progress?.outcomeIndex;
        return { metadata, matched, outcomeIndex };
      });
      const view = this.optimisticView;
      if (admission) await this.publisher.admitted(view, admission);
    });
  }

  /** One transaction orders every selected final in the batch. Reconcile only after durable commit. */
  async receiveCommand(...commands: IServiceExposedCommand[]): Promise<void> {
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
            const retained = await retainServiceFinalTx({
              nodeTables: this.nodeTables,
              db: this.db,
              definition: this.definition,
              sessionDefinition: this.sessionDefinition,
              tables: this.tables,
              command,
            });
            if (!retained) continue;
            changed = true;
            if (retained.delta) deltas.push(retained.delta);
            if (retained.evidence) evidence.push(retained.evidence);
          }
          if (!changed || !this.publisher.progress) return;
          const metadata = await readServiceNodeMetadata(
            this.db,
            this.nodeTables,
          );
          const indexes = await readServiceNodeIndexes(
            this.db,
            this.nodeTables,
          );
          const outcomeIndex = await readServiceNodeOutcomeIndex(
            this.db,
            this.nodeTables,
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
      if (!batch) return;
      await this.publisher.reconcile(view, batch);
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
    return this.gate.run(
      async () => (await this.readConnectedRecoveryMetadata()).nodeId,
    );
  }

  private async readConnectedRecoveryMetadata() {
    const [version] = await this.db.values<[number]>(sql`PRAGMA user_version`);
    if (!this.connected) {
      if (version?.[0] !== 24) {
        throw makeZerospinError('node-storage-reset-required');
      }
    } else {
      await serviceNodeDatabase.assertCurrentSchema(this.db);
    }
    const rows = await this.db.select().from(this.nodeTables.metadata).limit(2);
    if (rows.length !== 1) throw makeZerospinError('node-metadata-ambiguous');
    const metadata = rows[0]!;
    if (metadata.sessionKey !== (await sessionKey(this.definition.identity))) {
      throw makeZerospinError('node-storage-identity-mismatch');
    }
    Schema.decodeUnknownSync(makeAbbreviationIdSchema(coreAbbreviations.node))(
      metadata.nodeId,
    );
    return metadata;
  }

  /** Replace derived state while retaining every original producer allocation for authenticated replay. */
  async repairConnectedBaseline(
    baseline: IServiceNodeBaseline,
    assertCurrent: () => void = () => {},
  ): Promise<void> {
    await this.gate.run(async () => {
      assertCurrent();
      if (
        !Number.isSafeInteger(baseline.resolvedThrough) ||
        baseline.resolvedThrough < 0 ||
        !Number.isSafeInteger(baseline.serviceIndex) ||
        baseline.serviceIndex < 0 ||
        baseline.resolvedThrough > baseline.serviceIndex ||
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
          const command = readServiceNodeCommand(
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
          serviceIndex: baseline.serviceIndex,
          dispositionChainHash: baseline.dispositionChainHash,
        });
        assertCurrent();
      });
      this.clearConnectedRecoveryState();
    });
  }

  /** Replace all connected storage in one rollback-safe transaction. */
  async resetConnectedBaseline(
    baseline: IServiceNodeBaseline,
    assertCurrent: () => void = () => {},
  ): Promise<void> {
    await this.gate.run(async () => {
      assertCurrent();
      if (
        baseline.resolvedThrough !== 0 ||
        !Number.isSafeInteger(baseline.serviceIndex) ||
        baseline.serviceIndex < 0 ||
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
      const nodeId = await Effect.runPromise(
        makeIdFromAbbreviation({
          abbreviation: coreAbbreviations.node,
        }).pipe(Effect.provide(NanoIdFactory)),
      );
      await this.gate.transaction(async () => {
        this.gate.assertOpen();
        await readServiceNodeMetadata(this.db, this.nodeTables);
        await this.db.run(sql`PRAGMA defer_foreign_keys = ON`);
        assertCurrent();
        await this.db.delete(this.nodeTables.commands);
        for (const table of Object.values(this.tables)) {
          await this.db.delete(table);
        }
        for (const { table, value } of resources) {
          await this.db.insert(table).values(value);
        }
        await this.retainReadBaseline(nodeId, baseline);
        await this.db.update(this.nodeTables.metadata).set({
          nodeId,
          admittedThroughPushIndex: 0,
          serviceIndex: baseline.serviceIndex,
          dispositionChainHash: baseline.dispositionChainHash,
          pushPaused: false,
        });
        assertCurrent();
      });
      this.admissionRejection = null;
      this.clearConnectedRecoveryState();
    });
  }

  async admissionRejected(
    rejection: NonNullable<INodeStatus['admissionRejection']>,
  ): Promise<void> {
    await this.gate.run(async () => {
      await this.gate.transaction(async () => {
        const { admittedThroughPushIndex } = await readServiceNodeMetadata(
          this.db,
          this.nodeTables,
        );
        await retainAdmissionRejectionTx({
          db: this.db,
          commands: this.nodeTables.commands,
          admittedThroughPushIndex,
          rejection,
        });
      });
      this.admissionRejection = rejection;
      this.connectionState('blocked');
    });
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
    if (state === 'authenticating') {
      this.authenticationState = 'authenticating';
    } else if (
      state === 'offline' &&
      this.authenticationState === 'authenticating'
    ) {
      this.authenticationState = 'unavailable';
    }
    this.synchronization =
      this.checkpointConflict === null && !this.admissionRejection
        ? state
        : 'blocked';
    const cause =
      this.checkpointConflict ??
      (this.admissionRejection
        ? makeZerospinError(this.admissionRejection.failure)
        : failure);
    this.connectionFailure =
      cause === undefined
        ? null
        : encodeNodeFailure('node-synchronization-failed', cause);
    // A status change during capture must queue behind registration of the new lease.
    void this.gate.run(async () => this.publisher.publish());
  }

  status(): INodeStatus {
    const denied = this.suspended || this.authenticationRejected;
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
        denied ||
        this.persistenceFailure !== null ||
        this.publisher.failure !== null ||
        this.synchronization === 'blocked',
      admissionRejection: denied ? null : this.admissionRejection,
      failure:
        this.persistenceFailure === null && this.publisher.failure === null
          ? denied && this.admissionRejection
            ? null
            : this.connectionFailure
          : encodeNodeFailure(
              'node-persistence-failed',
              this.persistenceFailure ?? this.publisher.failure,
            ),
    };
  }

  async authenticated(
    identity: IServiceNodeDefinition['identity'],
    current: () => boolean = () => true,
  ): Promise<void> {
    this.gate.assertOpen();
    if (
      (await sessionKey(identity)) !==
      (await sessionKey(this.definition.identity))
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
      this.publisher.publish();
    });
  }
}
