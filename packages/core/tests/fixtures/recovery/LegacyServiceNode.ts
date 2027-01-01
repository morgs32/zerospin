import { compileSqliteTableDefinition } from '@zerospin/core/drizzle/definition/compileSqliteTableDefinition';
import type { IEncodedResourceShape } from '@zerospin/core/models/types';
import { readAdmissionRejection } from '@zerospin/core/Node/admissionRejection';
import { hasNodeCommandFinal } from '@zerospin/core/Node/hasNodeCommandFinal';
import { nodeStorageUpgradeError } from '@zerospin/core/Node/nodeStorageUpgradeError';
import {
  connectedReadDeclarations,
  readBaselineResolvedThrough,
  rebuildConnectedReadTablesTx,
  retainConnectedReadBaselineTx,
} from '@zerospin/core/Node/rebuildConnectedReadTables';
import { makeEncodedRowFromResource } from '@zerospin/core/Node/resourceEnvelope';
import { sessionKey } from '@zerospin/core/Node/sessionKey';
import { validateNodeStorageSchema } from '@zerospin/core/Node/validateNodeStorageSchema';
import { hasServiceNodeCheckpoint } from '@zerospin/core/ServiceNode/hasServiceNodeCheckpoint';
import { readServiceNodeIndexes } from '@zerospin/core/ServiceNode/readServiceNodeIndexes';
import { readServiceNodeMetadata } from '@zerospin/core/ServiceNode/readServiceNodeMetadata';
import { readServiceNodeCommand } from '@zerospin/core/ServiceNode/readServiceNodeRecord';
import {
  ServiceNode,
  type IServiceNodeCommandRow,
  type IServiceNodeSnapshot,
} from '@zerospin/core/ServiceNode/ServiceNode';
import { verifyServiceOutcomeUpgrade } from '@zerospin/core/ServiceNode/serviceNodeDatabase';
import { serviceNodeTables } from '@zerospin/core/ServiceNode/serviceNodeTables';
import type { IServiceNodeCommand } from '@zerospin/core/ServiceNode/types';
import { coreAbbreviations } from '@zerospin/core/utils/coreAbbreviations';
import { makeZerospinError } from '@zerospin/error';
import { makeAbbreviationIdSchema, makeShapeCodecs } from '@zerospin/shapes';
import { and, eq, gt, isNotNull, isNull, not, sql } from 'drizzle-orm';
import * as Schema from 'effect/Schema';

import {
  readServiceFinalCommand,
  type IServiceExposedCommand,
} from './legacyServiceFinal.ts';
import { legacyServiceNodeDatabase } from './legacyServiceNodeDatabase.ts';
import { readServiceNodeOutcomeIndex } from './readLegacyServiceNodeOutcomeIndex.ts';
import { retainServiceFinalTx } from './retainServiceFinalTx.ts';

type IServiceNodeBaseline = Readonly<{
  serviceIndex: number;
  dispositionChainHash: string;
  resolvedThrough: number;
  resources: readonly IEncodedResourceShape[];
}>;

/** Produce historical stores for migration and legacy replica behavior fixtures. */
export class LegacyServiceNode extends ServiceNode {
  private connected = false;

  protected override readOutcomeIndex(afterPushIndex = 0) {
    return readServiceNodeOutcomeIndex(
      this.db,
      serviceNodeTables,
      afterPushIndex,
    );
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
          this.confirmedStorage.readTableDefinitions,
          this.confirmedStorage.sessionDefinition.models,
        );
        const opened = await legacyServiceNodeDatabase.initializeSchema(
          this.db,
          {
            transaction: this.gate.transaction,
            create,
            readTables: this.confirmedStorage.readTableDefinitions,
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
          },
        );
        this.admissionRejection = await this.gate.transaction(async () => {
          const metadata = await readServiceNodeMetadata(
            this.db,
            serviceNodeTables,
          );
          if (!create && !hasServiceNodeCheckpoint(metadata)) {
            throw makeZerospinError('node-storage-incomplete');
          }
          await this.openConnectedReadTables(metadata, readBaseline);
          return readAdmissionRejection(
            this.db,
            serviceNodeTables.commands,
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

  async initialize(create = true): Promise<boolean> {
    return this.gate.run(() =>
      this.gate.transaction(async () => {
        const [version] = await this.db.values<[number]>(
          sql`PRAGMA user_version`,
        );
        const tables = await this.db.all<{ name: string }>(
          sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`,
        );
        const resources = this.confirmedStorage.readTableDefinitions;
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
            serviceNodeTables,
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

  private async openConnectedReadTables(
    metadata: typeof serviceNodeTables.metadata.$inferSelect,
    fresh?: IServiceNodeBaseline,
  ) {
    const restored = await rebuildConnectedReadTablesTx({
      db: this.db,
      tables: this.confirmedStorage.tables,
      sessionDefinition: this.confirmedStorage.sessionDefinition,
      definitions: this.confirmedStorage.readTableDefinitions,
      nodeId: metadata.nodeId,
      positionColumn: 'serviceIndex',
      position: metadata.serviceIndex,
      dispositionChainHash: metadata.dispositionChainHash,
      fresh:
        fresh === undefined
          ? undefined
          : { ...fresh, position: fresh.serviceIndex },
      readOriginalProgress: async () => ({
        pushIndex: (await readServiceNodeIndexes(this.db, serviceNodeTables))
          .pushIndex,
        outcomeIndex: await readServiceNodeOutcomeIndex(
          this.db,
          serviceNodeTables,
        ),
      }),
      readResources: () => this.readAuthoritativeResources(),
    });
    if (restored.position !== metadata.serviceIndex) {
      await this.db.update(serviceNodeTables.metadata).set({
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
      this.confirmedStorage.readTableDefinitions,
      this.confirmedStorage.sessionDefinition.models,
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
          serviceNodeTables,
        );
        if (hasServiceNodeCheckpoint(metadata)) {
          throw makeZerospinError({
            code: 'node-baseline-already-initialized',
          });
        }
        const indexes = await readServiceNodeIndexes(
          this.db,
          serviceNodeTables,
        );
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
          const table = this.confirmedStorage.tables[resource.modelName];
          const model =
            this.confirmedStorage.sessionDefinition.models[resource.modelName];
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
        await this.db.update(serviceNodeTables.metadata).set({
          serviceIndex: baseline.serviceIndex,
          dispositionChainHash: baseline.dispositionChainHash,
        });
      }),
    );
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
        .from(serviceNodeTables.commands)
        .where(gt(serviceNodeTables.commands.nodeIndex, input.afterNodeIndex))
        .orderBy(serviceNodeTables.commands.nodeIndex)
        .limit(input.limit),
    );
  }

  private async readConnectedRecoveryMetadata() {
    const [version] = await this.db.values<[number]>(sql`PRAGMA user_version`);
    if (!this.connected) {
      if (version?.[0] !== 24) {
        throw makeZerospinError('node-storage-reset-required');
      }
    } else {
      await legacyServiceNodeDatabase.assertCurrentSchema(this.db);
    }
    const rows = await this.db
      .select()
      .from(serviceNodeTables.metadata)
      .limit(2);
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
        const table = this.confirmedStorage.tables[resource.modelName];
        const model =
          this.confirmedStorage.sessionDefinition.models[resource.modelName];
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
          .from(serviceNodeTables.commands)
          .where(isNotNull(serviceNodeTables.commands.pushIndex))
          .orderBy(serviceNodeTables.commands.pushIndex);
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
            this.confirmedStorage.sessionDefinition.contracts[
              command.commandName
            ];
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
          .delete(serviceNodeTables.commands)
          .where(isNull(serviceNodeTables.commands.pushIndex));
        for (const table of Object.values(this.confirmedStorage.tables)) {
          await this.db.delete(table);
        }
        for (const { table, value } of resources) {
          await this.db.insert(table).values(value);
        }
        await this.retainReadBaseline(metadata.nodeId, baseline);
        await this.db.update(serviceNodeTables.metadata).set({
          admittedThroughPushIndex: 0,
          serviceIndex: baseline.serviceIndex,
          dispositionChainHash: baseline.dispositionChainHash,
        });
        assertCurrent();
      });
      this.clearConnectedRecoveryState();
    });
  }

  protected override async readResolution(
    original: Extract<IServiceNodeCommand, { nodeId: string }>,
    metadata: IServiceNodeSnapshot['metadata'],
    capturedNodeIndex?: number,
  ) {
    if (original.id === null) return null;
    const journal = serviceNodeTables.commands;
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

  protected override readUnresolvedOriginals() {
    const journal = serviceNodeTables.commands;
    const pending = and(
      this.connected
        ? gt(journal.pushIndex, readBaselineResolvedThrough)
        : undefined,
      not(hasNodeCommandFinal({ journal, finalIndex: journal.serviceIndex })),
    );
    return this.db
      .select()
      .from(journal)
      .where(and(isNotNull(journal.pushIndex), pending))
      .orderBy(journal.nodeIndex);
  }

  /** One transaction orders every selected final in the batch. Reconcile only after durable commit. */
  async receiveCommand(...commands: IServiceExposedCommand[]): Promise<void> {
    const { db, definition, sessionDefinition, tables } = this.confirmedStorage;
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
              nodeTables: serviceNodeTables,
              db,
              definition,
              sessionDefinition,
              tables,
              command,
            });
            if (!retained) continue;
            changed = true;
            if (retained.delta) deltas.push(retained.delta);
            if (retained.evidence) evidence.push(retained.evidence);
          }
          if (!changed || !this.publisher.progress) return;
          const metadata = await readServiceNodeMetadata(db, serviceNodeTables);
          const indexes = await readServiceNodeIndexes(db, serviceNodeTables);
          const outcomeIndex = await readServiceNodeOutcomeIndex(
            db,
            serviceNodeTables,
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
}
