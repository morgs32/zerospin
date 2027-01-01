import {
  isZerospinError,
  makeZerospinError,
  type IZerospinErrorJson,
} from '@zerospin/error';
import { makeAbbreviationIdSchema } from '@zerospin/shapes';
import { and, desc, eq, gt, isNull, lt } from 'drizzle-orm';
import type { SqliteRemoteDatabase } from 'drizzle-orm/sqlite-proxy';
import * as Schema from 'effect/Schema';
import { isEqual } from 'es-toolkit';

import type { IAggregatePushResolution } from '../aggregateSession/AggregatePushResolutionSchema.ts';
import type { IAggregateCheckpoint } from '../aggregateSession/AggregateResourceChangesSchema.ts';
import type { IAggregateSessionDefinition } from '../aggregateSession/types.ts';
import type { IEncodedResourceShape } from '../models/types.ts';
import {
  readAdmissionRejection,
  retainAdmissionRejectionTx,
} from '../Node/admissionRejection.ts';
import { bindNodeCommandIdTx } from '../Node/bindNodeCommandIdTx.ts';
import { encodeNodeFailure } from '../Node/encodeNodeFailure.ts';
import { localSubmission } from '../Node/localSubmission.ts';
import type { INodeOptimisticView } from '../Node/makeNodeOptimisticView.ts';
import { makeNodePublisher } from '../Node/makeNodePublisher.ts';
import { makeNodeSqlGate } from '../Node/makeNodeSqlGate.ts';
import type { INodePushAdmission } from '../Node/NodePushAdmissionSchema.ts';
import { nodeStorageUpgradeError } from '../Node/nodeStorageUpgradeError.ts';
import { sessionKey } from '../Node/sessionKey.ts';
import type {
  IAggregateNodeStream,
  INodeStatus,
  INodeSubscriber,
} from '../Node/types.ts';
import type { ISubmission, ISubmissionRequest } from '../submission/types.ts';
import { coreAbbreviations } from '../utils/coreAbbreviations.ts';

import { type AggregateNodeCommandCoverageSchema } from './AggregateNodeCommandSchema.ts';
import { pagedAggregateNodeDatabase } from './aggregateNodeDatabase.ts';
import { AggregateNodeStorage } from './AggregateNodeStorage.ts';
import {
  pagedAggregateTables,
  type aggregateNodeMetadata,
  type IAggregateNodeTables,
} from './aggregateNodeTables.ts';
import { hasAggregateNodeCheckpoint } from './hasAggregateNodeCheckpoint.ts';
import {
  installConfirmedChangesTx,
  readConfirmedBase,
} from './installConfirmedChangesTx.ts';
import { makeAggregateNodeSessions } from './makeAggregateNodeSessions.ts';
import {
  openPagedAggregateStorage,
  readAggregateView,
} from './openPagedAggregateStorage.ts';
import { readAggregateNodeIndexes } from './readAggregateNodeIndexes.ts';
import {
  isAggregateNodeCheckpointValid,
  readAggregateNodeMetadata,
} from './readAggregateNodeMetadata.ts';
import { readAggregateNodeOutcomeIndex } from './readAggregateNodeOutcomeIndex.ts';
import { readAggregateNodeCommand } from './readAggregateNodeRecord.ts';
import { readAggregateSubmission } from './readAggregateSubmission.ts';
import {
  confirmLiveRange,
  stageConfirmedChanges,
  type IAggregateAttachment,
  type IConfirmedBase,
  type IConfirmedChanges,
  type ILiveAggregateRange,
} from './stageConfirmedChanges.ts';
import type {
  IAggregateNodeCommand,
  IAggregateNodeDefinition,
} from './types.ts';

export type IAggregateNodeCommandRow =
  IAggregateNodeTables['commands']['$inferSelect'];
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
  readonly close;
  readonly prepareReset;
  private readonly storage;
  private persistenceFailure: unknown = null;
  private connectedRecoveryHandler: ((failure: unknown) => boolean) | undefined;
  private checkpointConflict: unknown = null;
  private authenticationRejected = false;
  private authenticationState = 'remembered';
  private suspended = false;
  private synchronization = 'offline';
  private connectionFailure: IZerospinErrorJson | null = null;
  private admissionRejection: INodeStatus['admissionRejection'] = null;

  private get nodeTables() {
    return pagedAggregateTables;
  }

  constructor(
    readonly db: SqliteRemoteDatabase,
    readonly definition: IAggregateNodeDefinition,
    private readonly optimisticView: INodeOptimisticView<
      Extract<IAggregateNodeCommand, { nodeId: string }>
    >,
    private readonly sessionDefinition: IAggregateSessionDefinition,
  ) {
    this.storage = new AggregateNodeStorage(db, definition, sessionDefinition);
    this.gate = makeNodeSqlGate(db, cause => {
      this.persistenceFailure = cause;
      if (!this.deferConnectedRecovery(cause)) this.publisher.publish();
    });
    this.subscriptions = makeAggregateNodeSessions({
      gate: this.gate,
      storage: this.storage,
      capture: requests => this.readSnapshot(requests),
      blockedWork: () => this.status().blockedWork,
      closeReads: () => optimisticView.close(),
    });
    this.close = this.subscriptions.close;
    this.prepareReset = this.subscriptions.prepareReset;
    this.publisher = makeNodePublisher<IAggregateNodeStream>({
      identity: this.definition.identity,
      state: () => this.status(),
      subscriptions: this.subscriptions,
      recover: () => this.gate.transaction(() => this.readSnapshot()),
    });
  }

  private pagedStorage: 'blocked' | 'needsSnapshot' | 'ready' = 'blocked';
  // Each authentication owns a fresh snapshot, even when renewal keeps all claims.
  private verifiedIdentity: IAggregateNodeDefinition['identity'] | undefined;

  private get needsSnapshot() {
    return (
      this.pagedStorage === 'needsSnapshot' || this.pagedStorage === 'blocked'
    );
  }

  requiresConfirmedSnapshot(): boolean {
    return this.pagedStorage === 'needsSnapshot';
  }

  /** Open only under the exclusive Node lease and with a host that supports paged recovery. */
  async initializePagedStorage(create = true) {
    return this.gate
      .run(async () => {
        this.pagedStorage = 'blocked';
        this.verifiedIdentity = undefined;
        const { created, ready, metadata } = await openPagedAggregateStorage(
          this.storage,
          this.gate,
          create,
        );
        this.admissionRejection = await readAdmissionRejection(
          this.db,
          pagedAggregateTables.commands,
          metadata.admittedThroughPushIndex,
        );
        if (this.admissionRejection) this.connectionState('blocked');
        this.pagedStorage = ready ? 'ready' : 'needsSnapshot';
        return { created, needsSnapshot: !ready, nodeId: metadata.nodeId };
      })
      .catch(error => {
        throw nodeStorageUpgradeError(error);
      });
  }

  private async captureAttachment(attachment: IAggregateAttachment) {
    const { verifiedIdentity } = this;
    const { nodeId } = attachment;
    const binding = structuredClone(this.definition);
    const assertCurrent = () => {
      this.gate.assertOpen();
      if (this.pagedStorage === 'blocked') {
        throw makeZerospinError('node-storage-upgrade-invalid');
      }
      attachment.assertCurrent();
      if (
        !verifiedIdentity ||
        verifiedIdentity !== this.verifiedIdentity ||
        this.suspended ||
        this.authenticationRejected ||
        this.authenticationState !== 'verified' ||
        attachment.nodeId !== nodeId ||
        !isEqual(this.definition, binding) ||
        !isEqual(attachment.identity, verifiedIdentity) ||
        !isEqual(attachment.lock, binding.lock)
      ) {
        throw makeZerospinError('node-authentication-identity-mismatch');
      }
    };
    return this.gate.run(async () => {
      assertCurrent();
      const { base } = await readConfirmedBase(
        this.storage,
        nodeId,
        this.needsSnapshot,
      );
      return {
        base,
        nodeId,
        assertCurrent,
        persistenceFailure: this.persistenceFailure,
      };
    });
  }

  /** Stage the authorized selection and private results without holding the SQL gate over RPC. */
  async reconcile(attachment: IAggregateAttachment) {
    const captured = await this.captureAttachment(attachment);
    const changes = await stageConfirmedChanges(
      attachment,
      captured.base,
      captured.assertCurrent,
    );
    await this.installChanges(captured, changes);
  }

  async receiveRange(
    attachment: IAggregateAttachment,
    frame: ILiveAggregateRange,
  ) {
    const captured = await this.captureAttachment(attachment);
    const live = confirmLiveRange(captured.base, frame);
    const changes =
      live.changes ??
      (await stageConfirmedChanges(
        attachment,
        captured.base,
        captured.assertCurrent,
      ));
    await this.installChanges(captured, changes, live);
  }

  private async installChanges(
    captured: {
      nodeId: string;
      base: IConfirmedBase;
      persistenceFailure: unknown;
      assertCurrent(): void;
    },
    changes: IConfirmedChanges,
    live: {
      liveRangeEndpoints?: readonly IAggregateCheckpoint[];
      discardedResolutions?: readonly IAggregatePushResolution[];
    } = {},
  ) {
    await this.gate.run(async () => {
      const batch = await this.gate
        .transaction(() =>
          installConfirmedChangesTx({
            ...captured,
            changes,
            liveRangeEndpoints: live.liveRangeEndpoints ?? [],
            discardedResolutions: live.discardedResolutions ?? [],
            storage: this.storage,
            needsSnapshot: this.needsSnapshot,
          }),
        )
        .catch(failure => {
          if (
            isZerospinError(failure) &&
            failure.code === 'node-index-invalid'
          ) {
            this.checkpointConflict = failure;
            this.connectionState('blocked', failure);
          }
          throw failure;
        });
      if (!batch) return;
      this.pagedStorage = 'ready';
      if (
        changes.replace &&
        captured.persistenceFailure === this.persistenceFailure
      ) {
        this.persistenceFailure = null;
      }
      if (!this.publisher.progress) return;
      if (changes.replace) {
        this.publisher.reset();
        this.subscriptions.resnapshot();
      } else {
        await this.publisher.reconcile(this.optimisticView, batch);
      }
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
    if (this.pagedStorage === 'blocked') {
      throw makeZerospinError('node-storage-upgrade-invalid');
    }
    if (this.needsSnapshot) {
      throw makeZerospinError({
        code: 'node-read-tables-snapshot-required',
        message:
          'Reconnect to install an authenticated snapshot. Stored submissions are preserved.',
      });
    }
    try {
      const metadata = await readAggregateNodeMetadata(
        this.db,
        this.nodeTables,
      );
      const indexes = await readAggregateNodeIndexes(this.db, this.nodeTables);
      const outcomeIndex = await readAggregateNodeOutcomeIndex(
        this.db,
        this.nodeTables,
      );
      const commandCoverage = await this.storage.readCommandCoverage(
        pendingCommands,
        metadata,
        indexes.nodeIndex,
      );
      const viewResources =
        authoritative || !hasAggregateNodeCheckpoint(metadata)
          ? await this.storage.readAuthoritativeResources()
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
    const { metadata } = progress;
    const view = this.optimisticView;
    if (this.publisher.covers(progress)) {
      return this.publisher.capture(progress, () => view.snapshot());
    }
    const unresolved = await this.readUnresolvedOriginals();
    const commands = unresolved.map(row =>
      readAggregateNodeCommand(row, metadata.nodeId, this.definition),
    );
    const resources = await this.storage.readAuthoritativeResources();
    return this.publisher.capture(progress, () => {
      view.rebuild(resources, commands);
      return view.snapshot();
    });
  }

  private readUnresolvedOriginals() {
    const { commands } = this.nodeTables;
    return this.db
      .select()
      .from(commands)
      .where(and(isNull(commands.aggregateIndex), isNull(commands.failure)))
      .orderBy(commands.pushIndex);
  }

  /** Newest first. Keep complete execution evidence private to this verified Node. */
  readSubmissions({
    beforePushIndex,
    limit,
  }: ISubmissionRequest): Promise<readonly ISubmission[]> {
    return this.gate.run(async () => {
      if (this.pagedStorage === 'blocked') {
        throw makeZerospinError('node-storage-upgrade-invalid');
      }
      if (
        !Number.isSafeInteger(limit) ||
        limit < 1 ||
        limit > 100 ||
        (beforePushIndex !== undefined &&
          (!Number.isSafeInteger(beforePushIndex) || beforePushIndex < 1))
      ) {
        throw makeZerospinError('node-history-page-invalid');
      }
      if (this.suspended || this.authenticationRejected) return [];
      const { nodeId, sessionKey: retained } = await readAggregateNodeMetadata(
        this.db,
      );
      if (retained !== (await sessionKey(this.definition.identity))) {
        throw makeZerospinError('node-storage-identity-mismatch');
      }
      await readAggregateView(this.storage, nodeId);
      const { commands } = this.nodeTables;
      const rows = await this.db
        .select()
        .from(commands)
        .where(
          beforePushIndex ? lt(commands.pushIndex, beforePushIndex) : undefined,
        )
        .orderBy(desc(commands.pushIndex))
        .limit(limit);
      return rows.map(row => {
        const original = readAggregateSubmission(this.storage, row, nodeId);
        const submission = localSubmission(original, row.failure);
        return {
          ...submission,
          pushIndex: original.pushIndex,
          aggregateVersion: original.aggregateVersion,
          aggregateIndex: original.aggregateIndex,
          outcome: original.outcome ?? submission.outcome,
        };
      });
    });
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
      () => this.publisher.progress,
      (evidence, appended) =>
        this.publisher.retained(this.optimisticView, evidence, appended),
    );
  }

  async setPushPaused(pushPaused: boolean): Promise<void> {
    const check = this.subscriptions.guardMutation();
    await this.gate.run(async () => {
      await this.gate.transaction(async () => {
        check();
        await readAggregateNodeMetadata(this.db, this.nodeTables);
        await this.db.update(this.nodeTables.metadata).set({ pushPaused });
      });
      this.publisher.setPushPaused(pushPaused);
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
      return readAggregateNodeCommand(row, metadata.nodeId, this.definition);
    });
  }

  /** A socket follows the installed checkpoint and this Node's private progress. */
  synchronizationProgress() {
    return this.gate.run(async () => {
      const progress = await this.readFinalProgress(
        this.pagedStorage === 'needsSnapshot',
      );
      const confirmedView =
        this.pagedStorage === 'ready'
          ? (await readAggregateView(this.storage, progress.metadata.nodeId))
              .view
          : null;
      return { ...progress, confirmedView };
    });
  }

  /** An authenticated repair replaces the confirmed view only on successful install. */
  requireFreshConfirmedView(isCurrent: () => boolean) {
    return this.gate.run(async () => {
      if (!isCurrent()) throw makeZerospinError('node-tab-detached');
      if (this.pagedStorage === 'blocked') {
        throw makeZerospinError('node-storage-upgrade-invalid');
      }
      this.pagedStorage = 'needsSnapshot';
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
    if (this.pagedStorage === 'blocked') {
      throw makeZerospinError('node-storage-upgrade-invalid');
    }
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
          row.failure !== null ||
          input.pushIndex > metadata.admittedThroughPushIndex + 1 ||
          (input.admission._tag === 'Admitted' &&
            row.id !== null &&
            row.id !== input.admission.id)
        ) {
          throw makeZerospinError({ code: 'node-admission-conflict' });
        }
        if (input.admission._tag === 'Admitted' && row.id === null) {
          const id = input.admission.id;
          await bindNodeCommandIdTx({
            db: this.db,
            commands: this.nodeTables.commands,
            nodeIndex: row.nodeIndex,
            id,
            conflict: 'node-admission-conflict',
          });
        }
        if (input.pushIndex > metadata.admittedThroughPushIndex) {
          metadata.admittedThroughPushIndex = input.pushIndex;
          await this.db
            .update(this.nodeTables.metadata)
            .set({ admittedThroughPushIndex: input.pushIndex });
        } else {
          return;
        }
        return {
          metadata,
          matched: undefined,
          outcomeIndex: this.publisher.progress?.outcomeIndex,
        };
      });
      if (admission) {
        await this.publisher.admitted(this.optimisticView, admission);
      }
    });
  }

  private async readFinalProgress(recoveringView = false) {
    const stored = await (recoveringView
      ? this.readConnectedRecoveryMetadata()
      : readAggregateNodeMetadata(this.db, this.nodeTables));
    const metadata = isAggregateNodeCheckpointValid(stored)
      ? stored
      : { ...stored, aggregateIndex: null, dispositionChainHash: null };
    const indexes = await readAggregateNodeIndexes(this.db, this.nodeTables);
    const outcomeIndex = await readAggregateNodeOutcomeIndex(
      this.db,
      this.nodeTables,
      undefined,
      this.publisher.progress?.outcomeIndex,
    );
    return { metadata, ...indexes, outcomeIndex };
  }

  /** Connected owners claim local failures before delivery can publish a terminal state. */
  setConnectedRecoveryHandler(handler?: (failure: unknown) => boolean): void {
    this.connectedRecoveryHandler = handler;
  }

  /** Release a claimed failure hold when recovery cannot reach a replacement. */
  failConnectedRecovery(failure: unknown): void {
    this.subscriptions.resume();
    this.connectionState('blocked', failure);
  }

  private deferConnectedRecovery(failure: unknown): boolean {
    if (this.connectedRecoveryHandler?.(failure) !== true) return false;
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
    if (this.pagedStorage === 'blocked') {
      throw makeZerospinError('node-storage-upgrade-invalid');
    }
    await pagedAggregateNodeDatabase.assertCurrentSchema(this.db);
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

  async admissionRejected(
    rejection: NonNullable<INodeStatus['admissionRejection']>,
  ): Promise<void> {
    await this.gate.run(async () => {
      await this.gate.transaction(async () => {
        const { admittedThroughPushIndex } = await readAggregateNodeMetadata(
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
      if (!this.admissionRejection && this.publisher.progress) {
        this.publisher.reset();
        this.subscriptions.resnapshot();
      }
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
        !this.needsSnapshot &&
        this.persistenceFailure === null &&
        this.publisher.failure === null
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
        this.needsSnapshot ||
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
    identity: IAggregateNodeDefinition['identity'],
    current: () => boolean = () => true,
  ): Promise<void> {
    this.gate.assertOpen();
    const verifiedIdentity = structuredClone(identity);
    if (
      (await sessionKey(verifiedIdentity)) !==
        (await sessionKey(this.definition.identity)) ||
      !isEqual(
        verifiedIdentity.claims.identityBindings,
        this.definition.identity.claims.identityBindings,
      ) ||
      !isEqual(
        verifiedIdentity.claims.projection,
        this.definition.identity.claims.projection,
      )
    ) {
      throw makeZerospinError({
        code: 'node-authentication-identity-mismatch',
      });
    }
    await this.gate.run(async () => {
      if (!current()) {
        throw makeZerospinError({ code: 'node-authentication-cancelled' });
      }
      this.verifiedIdentity = verifiedIdentity;
      this.authenticationRejected = false;
      this.authenticationState = 'verified';
      this.suspended = false;
      this.publisher.publish();
    });
  }

  async rejectAuthentication(): Promise<void> {
    await this.gate.run(async () => {
      this.verifiedIdentity = undefined;
      this.authenticationRejected = true;
      this.publisher.publish();
    });
  }

  async clearAuthentication(): Promise<void> {
    await this.gate.run(async () => {
      this.verifiedIdentity = undefined;
      this.suspended = true;
      this.publisher.publish();
    });
  }
}
