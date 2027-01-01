import { isZerospinError, makeZerospinError } from '@zerospin/error';
import { makeAbbreviationIdSchema } from '@zerospin/shapes';
import { sql } from 'drizzle-orm';
import * as Schema from 'effect/Schema';
import { isEqual } from 'es-toolkit';

import type { IAggregateCheckpoint } from '../aggregateSession/AggregateResourceChangesSchema.ts';
import { makeAggregateSessionLock } from '../aggregateSession/make/makeAggregateSessionLock.ts';
import { SessionIdentityClaimsSchema } from '../aggregateSession/sessionIdentityBindings.ts';
import { canonicalSessionIdentity } from '../identity/sameSessionIdentity.ts';
import { assertNodeCommandPayload } from '../Node/assertNodeCommandPayload.ts';
import type { makeNodeSqlGate } from '../Node/makeNodeSqlGate.ts';
import { connectedReadDeclarations } from '../Node/rebuildConnectedReadTables.ts';
import { sessionKey } from '../Node/sessionKey.ts';
import { validateNodeStorageSchema } from '../Node/validateNodeStorageSchema.ts';

import { pagedAggregateNodeDatabase } from './aggregateNodeDatabase.ts';
import type { AggregateNodeStorage } from './AggregateNodeStorage.ts';
import {
  aggregateNodeTables,
  aggregateView,
  pagedAggregateTables,
} from './aggregateNodeTables.ts';
import {
  isAggregateNodeCheckpointValid,
  readAggregateNodeMetadata,
  readAggregateNodeProducerMetadata,
} from './readAggregateNodeMetadata.ts';
import { readAggregateNodeCommand } from './readAggregateNodeRecord.ts';
import { readAggregateSubmission } from './readAggregateSubmission.ts';

export function viewDeclarations(storage: AggregateNodeStorage) {
  const { definition, readTableDefinitions, sessionDefinition } = storage;
  const { identity, lock } = definition;
  const claims = Schema.decodeUnknownSync(SessionIdentityClaimsSchema)(
    identity.claims,
  );
  if (
    claims.aggregateId !== identity.aggregateId ||
    identity.aggregateName !== lock.aggregateName ||
    identity.aggregateVersion !== lock.aggregateVersion ||
    identity.actorName !== lock.origin.actorName ||
    identity.actorVersion !== lock.origin.actorVersion ||
    identity.sessionName !== lock.sessionName ||
    identity.systemName !== sessionDefinition.systemName ||
    !isEqual(claims.identityBindings, lock.identityBindings) ||
    !isEqual(makeAggregateSessionLock(sessionDefinition), lock)
  ) {
    throw makeZerospinError('node-storage-identity-mismatch');
  }
  const tables = connectedReadDeclarations(
    readTableDefinitions,
    sessionDefinition.models,
  );
  return canonicalSessionIdentity({ tables, projection: claims.projection });
}

export async function readAggregateView(
  storage: AggregateNodeStorage,
  nodeId: string,
) {
  const rows = await storage.db.select().from(aggregateView).limit(2);
  const [view] = rows;
  if (
    rows.length !== 1 ||
    !view ||
    view.slot !== 1 ||
    view.nodeId !== nodeId ||
    !isEqual(view.sessionLock, storage.definition.lock) ||
    !Number.isSafeInteger(view.nodeIndex) ||
    view.nodeIndex < 0
  ) {
    throw makeZerospinError('node-storage-identity-mismatch');
  }
  return view;
}

/** A selected final has neither a successful value nor an execution time. Keep it intact for recovery. */
function requireOriginalOutcome() {
  return makeZerospinError({
    code: 'node-storage-upgrade-original-outcome-required',
    message:
      'Recover complete original push outcomes, including finalizedAt, before upgrading this Node.',
  });
}

export async function validateOriginals(
  storage: AggregateNodeStorage,
  /** undefined uses the stored checkpoint; null means a damaged view must be repaired before exposure. */
  checkpoint?: IAggregateCheckpoint | null,
) {
  const { db, nodeTables, definition, sessionDefinition } = storage;
  const metadata = await (checkpoint === undefined
    ? readAggregateNodeMetadata(db, nodeTables)
    : readAggregateNodeProducerMetadata(db, nodeTables));
  const confirmed = checkpoint === undefined ? metadata : checkpoint;
  Schema.decodeUnknownSync(makeAbbreviationIdSchema('node'))(metadata.nodeId);
  const commands = nodeTables.commands;
  let pushIndex = 0;
  let nodeIndex = 0;
  let outcomeIndex = 0;
  let aggregateIndex = 0;
  const finals = new Set<string>();
  const admitted = new Set<string>();
  for (const row of await db
    .select()
    .from(commands)
    .orderBy(commands.nodeIndex)) {
    if (row.pushIndex === null && 'exposedDelta' in row) {
      if (
        row.sessionId !== null ||
        row.sessionIndex !== null ||
        row.payload !== null ||
        row.claims !== null ||
        row.stagingOutcome !== null ||
        !row.id ||
        row.aggregateIndex === null
      ) {
        throw makeZerospinError('node-command-input-missing');
      }
      finals.add(row.id);
    } else {
      const original =
        'exposedDelta' in row
          ? readAggregateNodeCommand(row, metadata.nodeId, definition)
          : readAggregateSubmission(storage, row, metadata.nodeId);
      if ('exposedDelta' in row) {
        assertNodeCommandPayload(
          sessionDefinition.contracts[original.commandName],
          original,
        );
      }
      if ('outcome' in original && original.outcome) {
        if (
          original.pushIndex !== ++outcomeIndex ||
          outcomeIndex > metadata.admittedThroughPushIndex ||
          !row.aggregateIndex ||
          row.aggregateIndex <= aggregateIndex ||
          (confirmed !== null &&
            (row.aggregateIndex > (confirmed.aggregateIndex ?? 0) ||
              (row.aggregateIndex === confirmed.aggregateIndex &&
                row.dispositionChainHash !== confirmed.dispositionChainHash)))
        ) {
          throw makeZerospinError('node-outcome-conflict');
        }
        aggregateIndex = row.aggregateIndex;
      }
      if (
        original.pushIndex !== ++pushIndex ||
        (original.id !== null &&
          pushIndex > metadata.admittedThroughPushIndex) ||
        (row.failure !== null &&
          pushIndex !== metadata.admittedThroughPushIndex + 1)
      ) {
        throw makeZerospinError('node-command-input-missing');
      }
      if ('exposedDelta' in row && original.id) admitted.add(original.id);
    }
    if (!Number.isSafeInteger(row.nodeIndex) || row.nodeIndex <= nodeIndex) {
      throw makeZerospinError('node-command-input-missing');
    }
    nodeIndex = row.nodeIndex;
  }
  if (
    !Number.isSafeInteger(metadata.admittedThroughPushIndex) ||
    metadata.admittedThroughPushIndex < 0 ||
    metadata.admittedThroughPushIndex > pushIndex
  ) {
    throw makeZerospinError('node-command-input-missing');
  }
  if (
    [...admitted].some(id => finals.has(id)) ||
    (finals.size && admitted.size < metadata.admittedThroughPushIndex)
  ) {
    throw requireOriginalOutcome();
  }
  return { metadata, nodeIndex };
}

/** Run under the host's exclusive Node lease. A resource mismatch cannot authorize a command rewrite. */
export async function openPagedAggregateStorage(
  storage: AggregateNodeStorage,
  gate: ReturnType<typeof makeNodeSqlGate>,
  create: boolean,
) {
  const { db, definition, readTableDefinitions } = storage;
  const declarations = viewDeclarations(storage);
  const sessionLock = definition.lock;
  const retained = await sessionKey(definition.identity);
  const opened = await pagedAggregateNodeDatabase.initializeSchema(db, {
    transaction: gate.transaction,
    create,
    readTables: readTableDefinitions,
    async verifyBinding() {
      const rows = await db.all<{ sessionKey: string; aggregateId: string }>(
        sql`SELECT sessionKey, aggregateId FROM nodeMetadata LIMIT 2`,
      );
      if (
        rows.length !== 1 ||
        rows[0]?.sessionKey !== retained ||
        rows[0].aggregateId !== definition.identity.aggregateId
      ) {
        throw makeZerospinError('node-storage-identity-mismatch');
      }
    },
    async initializeProducer() {
      await storage.insertProducer(retained);
      const { nodeId } = await readAggregateNodeMetadata(db);
      await db
        .insert(aggregateView)
        .values({ slot: 1, nodeId, nodeIndex: 0, sessionLock });
    },
    async prepareMigration(version) {
      if (version !== 25) {
        throw makeZerospinError('node-storage-upgrade-history-invalid');
      }
      storage.nodeTables = aggregateNodeTables;
      const { metadata, nodeIndex } = await validateOriginals(storage);
      const [exists] = await db.values(
        sql`SELECT 1 FROM sqlite_master WHERE type='table' AND name='nodeReadTableBaseline'`,
      );
      let compatible = false;
      if (exists) {
        const [old] = await db.all<{
          nodeId: string;
          resolvedThrough: number;
          declarations: string;
        }>(
          sql`SELECT nodeId, resolvedThrough, declarations FROM nodeReadTableBaseline WHERE slot = 1`,
        );
        if (old && old.nodeId !== metadata.nodeId) {
          throw makeZerospinError('node-storage-identity-mismatch');
        }
        if (old && old.resolvedThrough !== 0) throw requireOriginalOutcome();
        const saved = Schema.decodeUnknownOption(
          Schema.fromJsonString(Schema.JsonObject),
        )(old?.declarations);
        compatible =
          saved._tag === 'Some' &&
          canonicalSessionIdentity(saved.value) === declarations;
      }
      return async () => {
        await db.insert(aggregateView).values({
          slot: 1,
          nodeId: metadata.nodeId,
          nodeIndex,
          sessionLock,
          declarations: compatible ? declarations : null,
        });
      };
    },
  });
  storage.nodeTables = pagedAggregateTables;
  const producer = await readAggregateNodeProducerMetadata(db);
  const validCheckpoint = isAggregateNodeCheckpointValid(producer);
  const { metadata } = await validateOriginals(
    storage,
    validCheckpoint ? undefined : null,
  );
  const view = await readAggregateView(storage, metadata.nodeId);
  let ready =
    validCheckpoint &&
    view.declarations === declarations &&
    metadata.aggregateIndex !== null;
  if (ready) {
    try {
      await validateNodeStorageSchema(db, readTableDefinitions, {
        allowOtherTables: true,
      });
      await storage.readAuthoritativeResources();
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
