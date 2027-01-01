import {
  makeZerospinError,
  mapParseError,
  type IZerospinErrorJson,
} from '@zerospin/error';
import { makeIdFromAbbreviation } from '@zerospin/shapes';
import { and, desc, eq, gt, isNotNull, isNull, lt } from 'drizzle-orm';
import type { SqliteRemoteDatabase } from 'drizzle-orm/sqlite-proxy';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { isEqual, mapValues } from 'es-toolkit';

import { compileSqliteTableDefinition } from '../drizzle/definition/compileSqliteTableDefinition.ts';
import type { IEncodedResourceShape } from '../models/types.ts';
import {
  readAdmissionRejection,
  retainAdmissionRejectionTx,
} from '../Node/admissionRejection.ts';
import { assertSameNodeCommand } from '../Node/assertSameNodeCommand.ts';
import { bindNodeCommandIdTx } from '../Node/bindNodeCommandIdTx.ts';
import { encodeNodeFailure } from '../Node/encodeNodeFailure.ts';
import { localSubmission } from '../Node/localSubmission.ts';
import type { INodeOptimisticView } from '../Node/makeNodeOptimisticView.ts';
import { makeNodePublisher } from '../Node/makeNodePublisher.ts';
import { makeNodeResourceTables } from '../Node/makeNodeResourceTables.ts';
import { makeNodeSqlGate } from '../Node/makeNodeSqlGate.ts';
import { makeNodeSubscriptions } from '../Node/makeNodeSubscriptions.ts';
import type { INodeRetention } from '../Node/NodeCommandCoverage.ts';
import type { INodePushAdmission } from '../Node/NodePushAdmissionSchema.ts';
import { nodeStorageUpgradeError } from '../Node/nodeStorageUpgradeError.ts';
import { makeResourceFromEncodedRow } from '../Node/resourceEnvelope.ts';
import { sessionKey } from '../Node/sessionKey.ts';
import { sessionSubmissionKey } from '../Node/sessionSubmissionKey.ts';
import type {
  INodeStatus,
  INodeSubscriber,
  IServiceNodeStream,
} from '../Node/types.ts';
import type { IServiceCheckpoint } from '../serviceSession/ServiceResourceChangesSchema.ts';
import type { IServiceSessionDefinition } from '../serviceSession/types.ts';
import type { ISubmission, ISubmissionRequest } from '../submission/types.ts';
import { coreAbbreviations } from '../utils/coreAbbreviations.ts';
import { NanoIdFactory } from '../utils/NanoIdFactory.ts';

import { acceptServiceOriginalTx } from './acceptServiceOriginalTx.ts';
import { hasServiceNodeCheckpoint } from './hasServiceNodeCheckpoint.ts';
import {
  installConfirmedServiceChangesTx,
  readConfirmedServiceBase,
} from './installConfirmedServiceChangesTx.ts';
import { openPagedServiceStorage } from './openPagedServiceStorage.ts';
import { readServiceNodeIndexes } from './readServiceNodeIndexes.ts';
import { readServiceNodeMetadata } from './readServiceNodeMetadata.ts';
import { readPagedServiceOutcomeIndex } from './readServiceNodeOutcomeIndex.ts';
import {
  readServiceExecution,
  readServiceNodeCommand,
} from './readServiceNodeRecord.ts';
import {
  ServiceNodeCommandSchema,
  type ServiceNodeCommandCoverageSchema,
} from './ServiceNodeCommandSchema.ts';
import {
  serviceNodeTables,
  type IServiceNodeTables,
  type serviceNodeCommands,
  type serviceNodeMetadata,
} from './serviceNodeTables.ts';
import {
  stageConfirmedServiceChanges,
  type IServiceAttachment,
} from './stageConfirmedServiceChanges.ts';
import type { IServiceNodeCommand, IServiceNodeDefinition } from './types.ts';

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
  protected readonly gate;
  private readonly subscriptions;
  protected readonly publisher;
  private closing: Promise<void> | undefined;
  private readonly tables;
  private readonly readTableDefinitions;
  private persistenceFailure: unknown = null;
  private pagedStorage: 'blocked' | 'needsSnapshot' | 'ready' | undefined;
  private connectedRecoveryHandler: ((failure: unknown) => boolean) | undefined;
  private resetInProgress = false;
  private mutationGeneration = 0;
  protected checkpointConflict: unknown = null;
  private authenticationRejected = false;
  private authenticationState = 'remembered';
  private suspended = false;
  private synchronization = 'offline';
  private connectionFailure: IZerospinErrorJson | null = null;
  protected admissionRejection: INodeStatus['admissionRejection'] = null;

  private readonly nodeTables: IServiceNodeTables = serviceNodeTables;

  constructor(
    readonly db: SqliteRemoteDatabase,
    readonly definition: IServiceNodeDefinition,
    protected readonly optimisticView: INodeOptimisticView<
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

  protected get confirmedStorage() {
    return {
      db: this.db,
      definition: this.definition,
      sessionDefinition: this.sessionDefinition,
      tables: this.tables,
      readTableDefinitions: this.readTableDefinitions,
    };
  }

  async initializePagedStorage(create = true) {
    return this.gate
      .run(async () => {
        this.pagedStorage = 'blocked';
        const { created, ready, metadata } = await openPagedServiceStorage({
          storage: this.confirmedStorage,
          gate: this.gate,
          create,
          insertProducer: key => this.insertProducer(key),
          readResources: () => this.readAuthoritativeResources(),
        });
        this.admissionRejection = await readAdmissionRejection(
          this.db,
          this.nodeTables.commands,
          metadata.admittedThroughPushIndex,
        );
        if (this.admissionRejection) this.connectionState('blocked');
        this.pagedStorage = ready ? 'ready' : 'needsSnapshot';
        return { created, needsSnapshot: !ready, nodeId: metadata.nodeId };
      })
      .catch(failure => {
        throw nodeStorageUpgradeError(failure);
      });
  }

  /** A complete transfer is installed only while its authenticated attachment and exact base still hold. */
  async reconcile(
    attachment: IServiceAttachment,
    checkpoint?: IServiceCheckpoint,
  ) {
    const { nodeId } = attachment;
    const generation = this.mutationGeneration;
    const identityKey = await sessionKey(attachment.identity);
    const expectedKey = await sessionKey(this.definition.identity);
    const assertCurrent = () => {
      this.gate.assertOpen();
      attachment.assertCurrent();
      if (
        !this.pagedStorage ||
        this.pagedStorage === 'blocked' ||
        this.authenticationState !== 'verified' ||
        this.authenticationRejected ||
        this.suspended ||
        (this.resetInProgress && this.pagedStorage !== 'needsSnapshot') ||
        generation !== this.mutationGeneration ||
        attachment.nodeId !== nodeId ||
        identityKey !== expectedKey ||
        !isEqual(attachment.lock, this.definition.lock)
      ) {
        throw makeZerospinError('node-authentication-identity-mismatch');
      }
    };
    const storage = this.confirmedStorage;
    const { base } = await this.gate.run(async () => {
      assertCurrent();
      return readConfirmedServiceBase(
        storage,
        nodeId,
        this.pagedStorage !== 'ready',
      );
    });
    const changes = await stageConfirmedServiceChanges(
      attachment,
      base,
      assertCurrent,
    );
    if (
      checkpoint &&
      (changes.checkpoint.serviceIndex < checkpoint.serviceIndex ||
        (changes.checkpoint.serviceIndex === checkpoint.serviceIndex &&
          changes.checkpoint.dispositionChainHash !==
            checkpoint.dispositionChainHash))
    ) {
      throw makeZerospinError('node-execution-checkpoint-invalid');
    }
    await this.gate.run(async () => {
      const batch = await this.gate.transaction(() =>
        installConfirmedServiceChangesTx({
          storage,
          nodeId,
          base,
          changes,
          needsSnapshot: this.pagedStorage !== 'ready',
          assertCurrent,
        }),
      );
      if (!batch) return;
      this.pagedStorage = 'ready';
      if (changes.replace) {
        this.publisher.reset();
        this.subscriptions.resnapshot();
      } else if (this.publisher.progress) {
        await this.publisher.reconcile(this.optimisticView, batch);
      }
    });
  }

  protected readOutcomeIndex(_afterPushIndex = 0) {
    return readPagedServiceOutcomeIndex(this.db);
  }

  requireFreshConfirmedView(isCurrent: () => boolean) {
    return this.gate.run(async () => {
      if (!isCurrent()) throw makeZerospinError('node-tab-detached');
      if (!this.pagedStorage || this.pagedStorage === 'blocked') {
        throw makeZerospinError('node-storage-upgrade-invalid');
      }
      this.pagedStorage = 'needsSnapshot';
      this.clearConnectedRecoveryState();
    });
  }

  protected clearConnectedRecoveryState() {
    this.persistenceFailure = null;
    this.publisher.reset();
    this.checkpointConflict = null;
    this.synchronization = this.admissionRejection ? 'blocked' : 'offline';
    this.connectionFailure = null;
  }

  protected async insertProducer(retainedSessionKey: string) {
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
      const metadata = await this.readVisibleMetadata();
      const indexes = await readServiceNodeIndexes(
        this.db,
        this.nodeTables,
        this.pagedStorage !== undefined,
      );
      const outcomeIndex = await this.readOutcomeIndex();
      const commandCoverage = await this.readCommandCoverage(
        pendingCommands,
        metadata,
        indexes.nodeIndex,
      );
      const viewResources =
        this.pagedStorage === 'needsSnapshot'
          ? []
          : authoritative || !hasServiceNodeCheckpoint(metadata)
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

  protected async readAuthoritativeResources(): Promise<
    IEncodedResourceShape[]
  > {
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

  protected async readResolution(
    original: Extract<IServiceNodeCommand, { nodeId: string }>,
    metadata: IServiceNodeSnapshot['metadata'],
    capturedNodeIndex?: number,
  ) {
    if (original.id === null) return null;
    const journal = this.nodeTables.commands;
    const [row] = await this.db
      .select()
      .from(journal)
      .where(eq(journal.pushIndex, original.pushIndex));
    const outcome = row && readServiceExecution(row);
    if (
      !outcome ||
      !row ||
      row.executedServiceIndex === null ||
      metadata.serviceIndex === null
    ) {
      return null;
    }
    if (
      row.id !== original.id ||
      row.nodeIndex > (capturedNodeIndex ?? Number.MAX_SAFE_INTEGER) ||
      row.executedServiceIndex > metadata.serviceIndex ||
      (row.executedServiceIndex === metadata.serviceIndex &&
        row.executedDispositionChainHash !== metadata.dispositionChainHash)
    ) {
      throw makeZerospinError('session-snapshot-receipt-invalid');
    }
    return {
      id: original.id,
      commandName: original.commandName,
      serviceIndex: row.executedServiceIndex,
      failure: outcome._tag === 'Failure' ? outcome.failure : null,
    };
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

  protected readUnresolvedOriginals() {
    const journal = this.nodeTables.commands;
    return this.db
      .select()
      .from(journal)
      .where(
        and(isNotNull(journal.pushIndex), isNull(journal.executedServiceIndex)),
      )
      .orderBy(journal.nodeIndex);
  }

  /** Local producer order survives offline reopen and selected-view replacement. */
  readSubmissions(page: ISubmissionRequest): Promise<readonly ISubmission[]> {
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
        const submission = localSubmission(original, row.failure);
        const outcome = readServiceExecution(row);
        return {
          ...submission,
          pushIndex: original.pushIndex,
          serviceVersion: this.definition.identity.serviceVersion,
          serviceIndex: row.executedServiceIndex,
          outcome: outcome ?? submission.outcome,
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
          paged: this.pagedStorage !== undefined,
          blockedWork: () =>
            this.status().blockedWork || this.pagedStorage === 'needsSnapshot',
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
      if (this.status().blockedWork || this.pagedStorage === 'needsSnapshot') {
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
      const metadata = await this.readVisibleMetadata();
      const outcomeIndex = await this.readOutcomeIndex(
        this.publisher.progress?.outcomeIndex,
      );
      return { metadata, outcomeIndex };
    });
  }

  private async readVisibleMetadata() {
    const metadata = await readServiceNodeMetadata(this.db, this.nodeTables);
    if (this.pagedStorage === 'blocked') {
      throw makeZerospinError('node-storage-upgrade-invalid');
    }
    return this.pagedStorage === 'needsSnapshot'
      ? { ...metadata, serviceIndex: null, dispositionChainHash: null }
      : metadata;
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
          ? await this.readOutcomeIndex(this.publisher.progress?.outcomeIndex)
          : this.publisher.progress?.outcomeIndex;
        return { metadata, matched, outcomeIndex };
      });
      const view = this.optimisticView;
      if (admission) await this.publisher.admitted(view, admission);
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
