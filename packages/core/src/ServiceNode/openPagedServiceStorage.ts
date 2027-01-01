import { isZerospinError, makeZerospinError } from '@zerospin/error';
import { sql } from 'drizzle-orm';
import type { SQLiteTable } from 'drizzle-orm/sqlite-core';
import type { SqliteRemoteDatabase } from 'drizzle-orm/sqlite-proxy';
import * as Schema from 'effect/Schema';
import { isEqual } from 'es-toolkit';

import {
  compileSqliteTableDefinition,
  type ISqliteTableDefinition,
} from '../drizzle/definition/compileSqliteTableDefinition.ts';
import { canonicalSessionIdentity } from '../identity/sameSessionIdentity.ts';
import type { IEncodedResourceShape } from '../models/types.ts';
import { assertNodeCommandPayload } from '../Node/assertNodeCommandPayload.ts';
import type { makeNodeSqlGate } from '../Node/makeNodeSqlGate.ts';
import { connectedReadDeclarations } from '../Node/rebuildConnectedReadTables.ts';
import { sessionKey } from '../Node/sessionKey.ts';
import { validateNodeStorageSchema } from '../Node/validateNodeStorageSchema.ts';
import { makeServiceSessionLock } from '../serviceSession/make/makeServiceSessionLock.ts';
import { matchesServiceCheckpointView } from '../serviceSession/serviceCheckpointView.ts';
import { ServiceCheckpointViewSchema } from '../serviceSession/ServiceResourceChangesSchema.ts';
import type { IServiceSessionDefinition } from '../serviceSession/types.ts';

import { hasServiceNodeCheckpoint } from './hasServiceNodeCheckpoint.ts';
import { readServiceNodeMetadata } from './readServiceNodeMetadata.ts';
import {
  readServiceExecution,
  readServiceNodeCommand,
} from './readServiceNodeRecord.ts';
import {
  serviceNodeDatabase,
  verifyServiceOutcomeUpgrade,
} from './serviceNodeDatabase.ts';
import { serviceNodeTables, serviceView } from './serviceNodeTables.ts';
import type { IServiceNodeDefinition } from './types.ts';

export interface IServiceConfirmedStorage {
  db: SqliteRemoteDatabase;
  definition: IServiceNodeDefinition;
  sessionDefinition: IServiceSessionDefinition;
  tables: Record<string, SQLiteTable>;
  readTableDefinitions: readonly ISqliteTableDefinition[];
}

export function serviceViewDeclarations(storage: IServiceConfirmedStorage) {
  const { definition, readTableDefinitions, sessionDefinition } = storage;
  if (!isEqual(makeServiceSessionLock(sessionDefinition), definition.lock)) {
    throw makeZerospinError('node-storage-identity-mismatch');
  }
  return canonicalSessionIdentity(
    connectedReadDeclarations(readTableDefinitions, sessionDefinition.models),
  );
}

export async function readServiceView(
  db: SqliteRemoteDatabase,
  nodeId: string,
) {
  const [view, extra] = await db.select().from(serviceView).limit(2);
  if (
    !view ||
    extra ||
    view.slot !== 1 ||
    view.nodeId !== nodeId ||
    !Number.isSafeInteger(view.nodeIndex) ||
    view.nodeIndex < 0
  ) {
    throw makeZerospinError('node-storage-identity-mismatch');
  }
  return view;
}

/** Check the producer before replacing a selected view. Old selected finals cannot supply missing outcomes. */
async function validateOriginals(
  storage: IServiceConfirmedStorage,
  legacy = false,
) {
  const { db, definition, sessionDefinition } = storage;
  const metadata = await readServiceNodeMetadata(db);
  const { commands } = serviceNodeTables;
  const rows = await db.select().from(commands).orderBy(commands.nodeIndex);
  const selected = new Map(
    rows.filter(row => row.pushIndex === null).map(row => [row.id, row]),
  );
  if (selected.size && !legacy) {
    throw makeZerospinError('node-storage-upgrade-schema-mismatch');
  }
  let pushIndex = 0;
  let executionPosition = 0;
  let outcomeIndex = 0;
  for (const row of rows) {
    if (row.pushIndex === null) continue;
    const original = readServiceNodeCommand(row, metadata.nodeId, definition);
    assertNodeCommandPayload(
      sessionDefinition.contracts[original.commandName],
      original,
    );
    if (
      original.pushIndex !== ++pushIndex ||
      (row.id !== null && pushIndex > metadata.admittedThroughPushIndex) ||
      (row.failure !== null &&
        pushIndex !== metadata.admittedThroughPushIndex + 1)
    ) {
      throw makeZerospinError('node-command-input-missing');
    }
    const outcome = readServiceExecution(row);
    const final = row.id === null ? undefined : selected.get(row.id);
    if (final && outcome === null) {
      throw makeZerospinError('node-storage-upgrade-outcome-missing');
    }
    if (outcome !== null) {
      if (
        pushIndex !== ++outcomeIndex ||
        row.executedServiceIndex! <= executionPosition ||
        (metadata.serviceIndex !== null &&
          (row.executedServiceIndex! > metadata.serviceIndex ||
            (row.executedServiceIndex === metadata.serviceIndex &&
              row.executedDispositionChainHash !==
                metadata.dispositionChainHash))) ||
        (final &&
          (final.serviceIndex !== row.executedServiceIndex ||
            final.dispositionChainHash !== row.executedDispositionChainHash ||
            final.commandName !== row.commandName ||
            !isEqual(
              final.failure,
              outcome._tag === 'Failure' ? outcome.failure : null,
            )))
      ) {
        throw makeZerospinError('node-outcome-conflict');
      }
      executionPosition = row.executedServiceIndex!;
    }
  }
  if (
    !Number.isSafeInteger(metadata.admittedThroughPushIndex) ||
    metadata.admittedThroughPushIndex < 0 ||
    metadata.admittedThroughPushIndex > pushIndex
  ) {
    throw makeZerospinError('node-command-input-missing');
  }
  return { metadata, outcomeIndex };
}

export async function openPagedServiceStorage(props: {
  storage: IServiceConfirmedStorage;
  gate: ReturnType<typeof makeNodeSqlGate>;
  create: boolean;
  insertProducer(sessionKey: string): Promise<void>;
  readResources(): Promise<IEncodedResourceShape[]>;
}) {
  const { storage, gate, create, insertProducer, readResources } = props;
  const { db, definition, readTableDefinitions } = storage;
  const declarations = serviceViewDeclarations(storage);
  const retained = await sessionKey(definition.identity);
  const opened = await serviceNodeDatabase.initializeSchema(db, {
    transaction: gate.transaction,
    create,
    readTables: readTableDefinitions,
    async verifyBinding() {
      const metadata = await readServiceNodeMetadata(db);
      if (metadata.sessionKey !== retained) {
        throw makeZerospinError('node-storage-identity-mismatch');
      }
      await verifyServiceOutcomeUpgrade(db);
    },
    async initializeProducer() {
      await insertProducer(retained);
      const { nodeId } = await readServiceNodeMetadata(db);
      await db.insert(serviceView).values({ slot: 1, nodeId, nodeIndex: 0 });
    },
    async prepareMigration(version) {
      if (version === 24) {
        await validateNodeStorageSchema(
          db,
          Object.values(serviceNodeTables).map(table =>
            compileSqliteTableDefinition(table),
          ),
          { allowOtherTables: true },
        );
        const { metadata, outcomeIndex } = await validateOriginals(
          storage,
          true,
        );
        const [exists] = await db.values(
          sql`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'nodeReadTableBaseline'`,
        );
        if (exists) {
          const [baseline] = await db.all<{
            nodeId: string;
            resolvedThrough: number;
            declarations: string;
          }>(
            sql`SELECT nodeId, resolvedThrough, declarations FROM nodeReadTableBaseline WHERE slot = 1`,
          );
          if (baseline && baseline.nodeId !== metadata.nodeId) {
            throw makeZerospinError('node-storage-identity-mismatch');
          }
          if (baseline && baseline.resolvedThrough > outcomeIndex) {
            throw makeZerospinError('node-storage-upgrade-outcome-missing');
          }
          const retained = Schema.decodeUnknownOption(
            Schema.fromJsonString(Schema.JsonObject),
          )(baseline?.declarations);
          if (
            retained._tag === 'Some' &&
            canonicalSessionIdentity(retained.value) === declarations
          ) {
            return async () => {
              await db.update(serviceView).set({ declarations });
            };
          }
        }
      }
      return async () => {};
    },
  });
  const { metadata } = await validateOriginals(storage);
  const view = await readServiceView(db, metadata.nodeId);
  let ready =
    view.declarations === declarations &&
    hasServiceNodeCheckpoint(metadata) &&
    (view.view === null ||
      (Schema.is(ServiceCheckpointViewSchema)(view.view) &&
        matchesServiceCheckpointView(view.view, metadata)));
  if (ready) {
    try {
      await validateNodeStorageSchema(db, readTableDefinitions, {
        allowOtherTables: true,
      });
      await readResources();
    } catch (error) {
      if (
        !isZerospinError(error) ||
        (error.code !== 'node-storage-upgrade-schema-mismatch' &&
          !error.code.startsWith('node-resource-'))
      ) {
        throw error;
      }
      ready = false;
    }
  }
  return { ...opened, ready, metadata };
}
