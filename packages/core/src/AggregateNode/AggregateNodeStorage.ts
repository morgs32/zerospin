import { makeZerospinError } from '@zerospin/error';
import { makeIdFromAbbreviation } from '@zerospin/shapes';
import { and, eq, isNotNull, sql } from 'drizzle-orm';
import type { SqliteRemoteDatabase } from 'drizzle-orm/sqlite-proxy';
import * as Effect from 'effect/Effect';
import { mapValues } from 'es-toolkit';

import type { IAggregateSessionDefinition } from '../aggregateSession/types.ts';
import {
  compileSqliteTableDefinition,
  type ISqliteTableDefinition,
} from '../drizzle/definition/compileSqliteTableDefinition.ts';
import { makeResourceDbConfig } from '../drizzle/make/makeDbConfig/makeDbConfig.ts';
import type { IEncodedResourceShape } from '../models/types.ts';
import { assertSameNodeCommand } from '../Node/assertSameNodeCommand.ts';
import { makeNodeResourceTables } from '../Node/makeNodeResourceTables.ts';
import type { makeNodeSqlGate } from '../Node/makeNodeSqlGate.ts';
import {
  makeEncodedRowFromResource,
  makeResourceFromEncodedRow,
} from '../Node/resourceEnvelope.ts';
import { sessionKey } from '../Node/sessionKey.ts';
import { sessionSubmissionKey } from '../Node/sessionSubmissionKey.ts';
import { validateNodeStorageSchema } from '../Node/validateNodeStorageSchema.ts';
import { standaloneCommandOutcomes } from '../StandaloneNode/standaloneCommandOutcomes.ts';
import { coreAbbreviations } from '../utils/coreAbbreviations.ts';
import { NanoIdFactory } from '../utils/NanoIdFactory.ts';

import type { IAggregateNodeSnapshot } from './AggregateNode.ts';
import type { IAggregateNodeTables } from './aggregateNodeTables.ts';
import { hasAggregateNodeCheckpoint } from './hasAggregateNodeCheckpoint.ts';
import { readAggregateNodeIndexes } from './readAggregateNodeIndexes.ts';
import { readAggregateNodeMetadata } from './readAggregateNodeMetadata.ts';
import {
  readAggregateFinalCommand,
  readAggregateNodeCommand,
} from './readAggregateNodeRecord.ts';
import { readAggregateSubmission } from './readAggregateSubmission.ts';
import { publishedAggregateNodeTables } from './storage/publishedAggregateNodeTables.ts';
import type {
  IAggregateNodeBaseline,
  IAggregateNodeCommand,
  IAggregateNodeDefinition,
} from './types.ts';

const fixedAggregateNodeVersion = 22;
export const standaloneNodeVersion = 25;

export function standaloneNodeTables(
  readTables: readonly ISqliteTableDefinition[],
) {
  return [
    ...fixedAggregateNodeTables(readTables),
    compileSqliteTableDefinition(standaloneCommandOutcomes),
  ];
}

function fixedAggregateNodeTables(
  readTables: readonly ISqliteTableDefinition[],
) {
  return [
    compileSqliteTableDefinition(publishedAggregateNodeTables.metadata),
    compileSqliteTableDefinition(publishedAggregateNodeTables.commands),
    ...readTables,
  ];
}

/** Shared storage operations run under the owning Node's SQL gate. */
export class AggregateNodeStorage {
  readonly tables;
  readonly readTableDefinitions;
  nodeTables: IAggregateNodeTables = publishedAggregateNodeTables;

  constructor(
    readonly db: SqliteRemoteDatabase,
    readonly definition: IAggregateNodeDefinition,
    readonly sessionDefinition: IAggregateSessionDefinition,
    private readonly standaloneKey?: string,
  ) {
    this.tables = makeNodeResourceTables(sessionDefinition);
    // Only standalone executes against these tables. Bind its complete model graph
    // so SQLite can enforce references even when no tab is attached.
    this.readTableDefinitions =
      standaloneKey === undefined
        ? Object.values(this.tables).map(table =>
            compileSqliteTableDefinition(table),
          )
        : makeResourceDbConfig(sessionDefinition).definition.provisioning;
  }

  async initializeFixed(
    gate: ReturnType<typeof makeNodeSqlGate>,
    create = true,
  ): Promise<boolean> {
    return gate.run(async () => {
      const retainedSessionKey =
        this.standaloneKey ?? (await sessionKey(this.definition.identity));
      const standalone = this.standaloneKey !== undefined;
      const versionNumber = standalone
        ? standaloneNodeVersion
        : fixedAggregateNodeVersion;
      const tables = standalone
        ? standaloneNodeTables(this.readTableDefinitions)
        : fixedAggregateNodeTables(this.readTableDefinitions);
      // SQLite applies this setting per connection and ignores it in a transaction.
      if (this.standaloneKey !== undefined) {
        await this.db.run(sql`PRAGMA foreign_keys = ON`);
      }
      return gate.transaction(async () => {
        const [stored] = await this.db.values(
          sql`SELECT 1 FROM sqlite_master WHERE type IN ('table', 'view', 'trigger') AND name NOT LIKE 'sqlite_%' LIMIT 1`,
        );
        if (stored) {
          const [version] = await this.db.values<[number]>(
            sql`PRAGMA user_version`,
          );
          if (version?.[0] !== versionNumber) {
            throw makeZerospinError('node-storage-reset-required');
          }
          // A matching version and session lock do not prove the physical
          // tables enforce the references. Check before any recovery writes.
          if (this.standaloneKey !== undefined) {
            await validateNodeStorageSchema(this.db, tables);
          }
          const metadata = await readAggregateNodeMetadata(
            this.db,
            this.nodeTables,
          );
          if (
            metadata.aggregateId !== this.definition.identity.aggregateId ||
            metadata.sessionKey !== retainedSessionKey
          ) {
            throw makeZerospinError(
              this.standaloneKey === undefined
                ? 'node-storage-identity-mismatch'
                : 'standalone-storage-identity-mismatch',
            );
          }
          // Enabling foreign keys protects future writes. Audit existing rows
          // before an authoritative snapshot can expose an orphan.
          if (
            this.standaloneKey !== undefined &&
            tables.some(table => table.foreignKeys.length > 0)
          ) {
            const [violation] = await this.db.values(
              sql`PRAGMA foreign_key_check`,
            );
            if (violation) {
              throw makeZerospinError({
                code: 'node-resource-invalid',
                message:
                  'A stored standalone row references a missing resource.',
              });
            }
          }
          if (!create && !hasAggregateNodeCheckpoint(metadata)) {
            throw makeZerospinError('node-storage-incomplete');
          }
          return false;
        }
        if (!create) {
          throw makeZerospinError('node-storage-missing');
        }
        for (const table of tables) {
          await this.db.run(sql.raw(table.createTable));
          for (const index of table.indexes) {
            await this.db.run(sql.raw(index.sql));
          }
        }
        await this.insertProducer(retainedSessionKey);
        await this.db.run(sql.raw(`PRAGMA user_version = ${versionNumber}`));
        return true;
      });
    });
  }

  static makeNodeId() {
    return Effect.runPromise(
      makeIdFromAbbreviation({
        abbreviation: coreAbbreviations.node,
      }).pipe(Effect.provide(NanoIdFactory)),
    );
  }

  async insertProducer(retainedSessionKey: string, pushPaused = false) {
    await this.db.insert(this.nodeTables.metadata).values({
      nodeId: await AggregateNodeStorage.makeNodeId(),
      aggregateId: this.definition.identity.aggregateId,
      sessionKey: retainedSessionKey,
      admittedThroughPushIndex: 0,
      aggregateIndex: null,
      dispositionChainHash: null,
      pushPaused,
    });
  }

  async initializeBaselineTx(baseline: IAggregateNodeBaseline) {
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

    await this.db.update(this.nodeTables.metadata).set({
      aggregateIndex: baseline.aggregateIndex,
      dispositionChainHash: baseline.dispositionChainHash,
    });
    return metadata.nodeId;
  }

  async readAuthoritativeResources(): Promise<IEncodedResourceShape[]> {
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

  async readCommandCoverage(
    pendingCommands: readonly IAggregateNodeCommand[],
    metadata: typeof this.nodeTables.metadata.$inferSelect,
    capturedNodeIndex: number,
  ): Promise<IAggregateNodeSnapshot['commandCoverage']> {
    if (
      new Set(pendingCommands.map(sessionSubmissionKey)).size !==
      pendingCommands.length
    ) {
      throw makeZerospinError('node-snapshot-pending-ids-invalid');
    }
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
        this.standaloneKey !== undefined,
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

  async readResolution(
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
    if (!('exposedDelta' in row)) {
      const { outcome, aggregateIndex, commandName, id } =
        readAggregateSubmission(this, row, metadata.nodeId);
      if (
        !id ||
        !outcome ||
        !aggregateIndex ||
        aggregateIndex > (metadata.aggregateIndex ?? 0) ||
        row.pushIndex !== original.pushIndex ||
        (capturedNodeIndex !== undefined && row.nodeIndex > capturedNodeIndex)
      ) {
        throw makeZerospinError('session-snapshot-receipt-invalid');
      }
      return {
        id,
        commandName,
        aggregateIndex,
        failure: outcome._tag === 'Failure' ? outcome.failure : null,
      };
    }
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
}
