import { makeZerospinError } from '@zerospin/error';
import { eq, isNotNull } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import { isEqual } from 'es-toolkit';

import { makeTx } from '../drizzle/make/makeTx.ts';
import type { ITx } from '../drizzle/types.ts';
import { applySelectedResourcesTx } from '../Node/applySelectedResourcesTx.ts';
import {
  captureNodeViewTx,
  replaceNodeViewRowChangesTx,
} from '../Node/nodeViewRowChanges.ts';
import { hasServiceNodeCheckpoint } from '../ServiceNode/hasServiceNodeCheckpoint.ts';
import type { IServiceNodeSnapshot } from '../ServiceNode/ServiceNode.ts';
import type { IServiceSessionReplayRequirements } from '../sessionExecution/requirements.ts';

import { replayLocalServiceCommandsTx } from './replayLocalServiceCommandsTx.ts';
import { serviceSessionRepoDbConfig } from './serviceSessionRepoTables.ts';
import type {
  IServiceSessionDefinition,
  IServiceSessionDrizzleDb,
} from './types.ts';

type IProps<D extends IServiceSessionDefinition = IServiceSessionDefinition> = {
  db: IServiceSessionDrizzleDb;
  definition: D;

  sessionId: `sesn_${string}`;
  snapshot: IServiceNodeSnapshot;
  discardPending?: boolean;
  replaceCheckpoint?: boolean;
};

export function installServiceNodeView<D extends IServiceSessionDefinition>(
  props: IProps<D>,
): Effect.Effect<
  typeof serviceSessionRepoDbConfig.schema.serviceSessionMetadata.$inferSelect,
  unknown,
  IServiceSessionReplayRequirements<D>
>;

/*
 * Install a complete ServiceNode graph into this session in one transaction.
 * 1. Check identity and checkpoint continuity.
 * 2. Validate coverage of this session's retained inputs.
 * 3. Replace resources and merge resolutions into the original rows.
 * 4. Replay only local work outside the captured Node prefix.
 */
export function installServiceNodeView(
  props: IProps,
): Effect.Effect<
  typeof serviceSessionRepoDbConfig.schema.serviceSessionMetadata.$inferSelect,
  unknown,
  unknown
> {
  return Effect.fn('installServiceNodeView')(function* (
    props: IProps,
  ): Effect.fn.Return<
    typeof serviceSessionRepoDbConfig.schema.serviceSessionMetadata.$inferSelect,
    unknown,
    unknown
  > {
    const {
      db,
      definition,
      snapshot,
      discardPending = false,
      replaceCheckpoint = false,
      sessionId,
    } = props;
    return yield* makeTx('installServiceNodeView')(function* (tx: ITx) {
      const { commands, serviceSessionMetadata: metadataTable } =
        serviceSessionRepoDbConfig.schema;

      // 1 — A reset can replace progress. Ordinary views cannot rewind it.
      const checkpoint = snapshot.metadata;
      if (
        !hasServiceNodeCheckpoint(checkpoint) ||
        !Number.isSafeInteger(snapshot.nodeIndex) ||
        snapshot.nodeIndex < 0 ||
        snapshot.identity.systemName !== definition.systemName ||
        snapshot.identity.serviceName !== definition.serviceName ||
        snapshot.identity.serviceVersion !== definition.serviceVersion ||
        snapshot.identity.actorName !== definition.actorName ||
        snapshot.identity.actorVersion !== definition.actorVersion ||
        snapshot.identity.sessionName !== definition.sessionName
      ) {
        return yield* makeZerospinError('session-snapshot-identity-conflict');
      }
      const metadataRows = tx.select().from(metadataTable).all();
      if (metadataRows.length > 1) {
        return yield* makeZerospinError('session-metadata-ambiguous');
      }
      const before = metadataRows[0];
      if (
        !discardPending &&
        !replaceCheckpoint &&
        before !== undefined &&
        (snapshot.nodeIndex < before.afterNodeIndex ||
          checkpoint.serviceIndex < before.serviceIndex ||
          (checkpoint.serviceIndex === before.serviceIndex &&
            checkpoint.dispositionChainHash !== before.dispositionChainHash))
      ) {
        return yield* makeZerospinError('session-snapshot-checkpoint-conflict');
      }

      // 2 — A known allocation inside this snapshot needs explicit coverage.
      // A later submission can still be absent from the captured graph.
      const retained = discardPending ? [] : tx.select().from(commands).all();
      const completed = new Map(
        (replaceCheckpoint
          ? retained.filter(row => row.serviceIndex !== null)
          : []
        ).map(row => [row.sessionIndex, row]),
      );
      const rows = replaceCheckpoint
        ? retained.filter(row => row.serviceIndex === null)
        : retained;
      // Completed replica rows are derived evidence; pending original coordinates remain immutable.
      const commandCoverage = snapshot.commandCoverage.filter(coverage => {
        const previous = completed.get(coverage.sessionIndex);
        if (previous === undefined) return true;
        if (
          coverage.sessionId !== sessionId ||
          coverage.commandName !== previous.commandName ||
          coverage.nodeId !== previous.nodeId ||
          coverage.nodeIndex !== previous.nodeIndex ||
          coverage.pushIndex !== previous.pushIndex
        ) {
          throw makeZerospinError('session-staged-coordinate-conflict');
        }
        return false;
      });
      const own = new Map(rows.map(row => [row.sessionIndex, row]));
      const covered = new Set<number>();
      for (const coverage of commandCoverage) {
        const row = own.get(coverage.sessionIndex);
        if (
          row === undefined ||
          row.commandName !== coverage.commandName ||
          covered.has(coverage.sessionIndex)
        ) {
          return yield* makeZerospinError(
            'session-snapshot-pending-partition-invalid',
          );
        }
        covered.add(coverage.sessionIndex);
        if (
          coverage.sessionId !== sessionId ||
          (coverage.nodeIndex !== null &&
            (coverage.nodeIndex > snapshot.nodeIndex ||
              coverage.nodeId !== checkpoint.nodeId)) ||
          (row.nodeId !== null &&
            (row.nodeId !== coverage.nodeId ||
              row.nodeIndex !== coverage.nodeIndex ||
              row.pushIndex !== coverage.pushIndex))
        ) {
          return yield* makeZerospinError('session-staged-coordinate-conflict');
        }
        const resolution = coverage.resolution;
        if (
          coverage.nodeId !== null &&
          resolution !== null &&
          (resolution.commandName !== row.commandName ||
            resolution.serviceIndex > checkpoint.serviceIndex ||
            (row.serviceIndex !== null &&
              (row.serviceIndex !== resolution.serviceIndex ||
                !isEqual(
                  row.failure === null ? null : JSON.parse(row.failure),
                  resolution.failure,
                ))))
        ) {
          return yield* makeZerospinError('session-snapshot-receipt-invalid');
        }
      }
      for (const row of rows) {
        if (
          (row.nodeId === null) !== (row.pushIndex === null) ||
          (row.nodeId === null) !== (row.nodeIndex === null) ||
          (row.nodeIndex !== null &&
            (!Number.isSafeInteger(row.nodeIndex) ||
              row.nodeIndex < 1 ||
              row.pushIndex === null ||
              !Number.isSafeInteger(row.pushIndex) ||
              row.pushIndex < 1))
        ) {
          return yield* makeZerospinError('session-staged-coordinate-conflict');
        }
        if (row.nodeId !== null && row.nodeId !== checkpoint.nodeId) {
          return yield* makeZerospinError('node-epoch-changed');
        }
        if (
          row.serviceIndex === null &&
          row.nodeIndex !== null &&
          row.nodeIndex <= snapshot.nodeIndex &&
          !covered.has(row.sessionIndex)
        ) {
          return yield* makeZerospinError(
            'session-snapshot-pending-partition-invalid',
          );
        }
      }

      // 3 — Old inverses describe the previous graph. Keep the original staging
      // observations while transferring covered optimism to the Node.
      const previousView = captureNodeViewTx(tx, definition.models);
      yield* applySelectedResourcesTx({
        tx,
        models: definition.models,
        delta: { upserted: snapshot.resources, deleted: [] },
        replace: true,
      });
      if (discardPending) {
        tx.delete(commands).run();
        tx.delete(metadataTable).run();
      } else if (replaceCheckpoint) {
        tx.delete(commands).where(isNotNull(commands.serviceIndex)).run();
      }
      tx.update(commands).set({ inverseOperations: null }).run();
      for (const coverage of commandCoverage) {
        const resolution = coverage.resolution;
        tx.update(commands)
          .set({
            nodeId: coverage.nodeId,
            nodeIndex: coverage.nodeIndex,
            pushIndex: coverage.pushIndex,
            ...(resolution === null
              ? {}
              : {
                  serviceIndex: resolution.serviceIndex,
                  failure:
                    resolution.failure === null
                      ? null
                      : JSON.stringify(resolution.failure),
                }),
          })
          .where(eq(commands.sessionIndex, coverage.sessionIndex))
          .run();
      }
      tx.delete(metadataTable).run();
      tx.insert(metadataTable)
        .values({
          lastSessionIndex: before?.lastSessionIndex ?? 0,
          afterNodeIndex: snapshot.nodeIndex,
          serviceIndex: checkpoint.serviceIndex,
          dispositionChainHash: checkpoint.dispositionChainHash,
        })
        .run();

      // 4 — Compare the fully replayed graph to the previous view so live queries
      // observe the net change across replacement.
      yield* replayLocalServiceCommandsTx({
        tx,
        definition,
        encodedClaims: snapshot.identity.claims,
      });
      yield* replaceNodeViewRowChangesTx({ tx, previous: previousView });
      return tx.select().from(metadataTable).get()!;
    })(db);
  })(props);
}
