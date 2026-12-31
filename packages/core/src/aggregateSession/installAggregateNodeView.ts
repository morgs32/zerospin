import { makeZerospinError, mapParseError } from '@zerospin/error';
import { eq, inArray, isNotNull, isNull, or } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { hasAggregateNodeCheckpoint } from '../AggregateNode/hasAggregateNodeCheckpoint.ts';
import { makeTx } from '../drizzle/make/makeTx.ts';
import type { ITx } from '../drizzle/types.ts';
import {
  applyNodeViewResourcesTx,
  replaceNodeViewRowChangesTx,
} from '../Node/nodeViewRowChanges.ts';
import { reconcileNodeCoverage } from '../Node/reconcileNodeCoverage.ts';
import type { IAggregateNodeDelivery } from '../Node/types.ts';
import {
  validateNodeDelivery,
  type IInstalledNodeView,
} from '../Node/validateNodeDelivery.ts';
import type { IAggregateSessionReplayRequirements } from '../sessionExecution/requirements.ts';

import { aggregateSessionRepoDbConfig } from './aggregateSessionRepoDbConfig.ts';
import { replayLocalAggregateCommandsTx } from './replayLocalAggregateCommandsTx.ts';
import type {
  IAggregateSessionDefinition,
  IAggregateSessionDrizzleDb,
  ISessionId,
} from './types.ts';

type IMetadata =
  typeof aggregateSessionRepoDbConfig.schema.sessionMetadata.$inferSelect;
type IInstalled = IInstalledNodeView<IAggregateNodeDelivery>;
type IProps<
  D extends IAggregateSessionDefinition = IAggregateSessionDefinition,
> = {
  db: IAggregateSessionDrizzleDb;
  definition: D;
  standalone?: boolean | undefined;
  sessionId: ISessionId;
  discardPending?: boolean;
  replaceCheckpoint?: boolean;
  delivery: IAggregateNodeDelivery;
  installed?: IInstalled | undefined;
};

export function installAggregateNodeView<D extends IAggregateSessionDefinition>(
  props: IProps<D> & {
    delivery: Extract<IAggregateNodeDelivery, { _tag: 'Snapshot' }>;
  },
): Effect.Effect<
  IMetadata & IInstalled,
  unknown,
  IAggregateSessionReplayRequirements<D>
>;
export function installAggregateNodeView<D extends IAggregateSessionDefinition>(
  props: IProps<D>,
): Effect.Effect<
  (IMetadata & IInstalled) | 'gap',
  unknown,
  IAggregateSessionReplayRequirements<D>
>;

/*
 * Pass each successful installation back as installed for this attachment.
 * A gap leaves the Session untouched so the subscriber can request a new snapshot.
 * 1. Check the Aggregate binding, generation and checkpoint.
 * 2. Match evidence to the original Session commands.
 * 3. Install the AggregateNode view and its progress in the same transaction.
 * 4. Replay local predictions and publish only net changes.
 */
export function installAggregateNodeView(
  props: IProps,
): Effect.Effect<(IMetadata & IInstalled) | 'gap', unknown, unknown> {
  return Effect.fn('installAggregateNodeView')(function* (
    props: IProps,
  ): Effect.fn.Return<(IMetadata & IInstalled) | 'gap', unknown, unknown> {
    const {
      db,
      definition,
      delivery,
      installed,
      discardPending = false,
      standalone = false,
      replaceCheckpoint = false,
      sessionId,
    } = props;
    return yield* makeTx('installAggregateNodeView')(function* (tx: ITx) {
      const { commands, sessionMetadata: metadataTable } =
        aggregateSessionRepoDbConfig.schema;

      // 1 — A reset can replace progress. Ordinary views cannot rewind it.
      const checkpoint = delivery.metadata;
      if (
        !hasAggregateNodeCheckpoint(checkpoint) ||
        checkpoint.aggregateId !== delivery.identity.aggregateId ||
        delivery.identity.claims.aggregateId !==
          delivery.identity.aggregateId ||
        delivery.identity.systemName !== definition.systemName ||
        delivery.identity.aggregateName !== definition.aggregateName ||
        delivery.identity.aggregateVersion !== definition.aggregateVersion ||
        delivery.identity.actorName !== definition.actorName ||
        delivery.identity.actorVersion !== definition.actorVersion ||
        delivery.identity.sessionName !== definition.sessionName
      ) {
        return yield* makeZerospinError('session-snapshot-identity-conflict');
      }
      const metadataRows = tx.select().from(metadataTable).limit(2).all();
      if (metadataRows.length > 1) {
        return yield* makeZerospinError('session-metadata-ambiguous');
      }
      const before = metadataRows[0];
      if (before !== undefined && before.sessionId !== sessionId) {
        return yield* makeZerospinError('session-snapshot-identity-conflict');
      }
      const progress = yield* validateNodeDelivery({
        delivery,
        sessionId,
        installed,
        checkpoint: checkpoint.aggregateIndex,
        // A net Actor range advances one local installation regardless of its length.
        minimumInstalls: advance =>
          standalone ? advance : Math.min(1, advance),
        before: before && { ...before, position: before.aggregateIndex },
        discardPending,
        replaceCheckpoint,
      });
      if (progress === 'gap') return progress;

      // 2 — A delta carries only new evidence. Keep completed history off the ordinary read path.
      const requested = delivery.commandCoverage.map(
        entry => entry.sessionIndex,
      );
      const encoded = discardPending
        ? []
        : tx
            .select()
            .from(commands)
            .where(
              delivery._tag === 'Snapshot'
                ? undefined
                : or(
                    isNull(commands.aggregateIndex),
                    requested.length
                      ? inArray(commands.sessionIndex, requested)
                      : undefined,
                  ),
            )
            .orderBy(commands.sessionIndex)
            .all();
      const table = aggregateSessionRepoDbConfig.tables.commands;
      const rows = yield* Effect.forEach(encoded, row =>
        table.decodeRow(row),
      ).pipe(
        mapParseError({
          code: 'node-command-preparation-failed',
          prefix: 'Invalid retained Aggregate command',
        }),
      );
      const { allocations, uncovered } = yield* reconcileNodeCoverage({
        rows,
        delivery,
        sessionId,
        replaceCheckpoint,
        checkpoint: checkpoint.aggregateIndex,
        position: command => command.aggregateIndex,
      });

      // 3 — Undo the prior predictions before applying rows and their matching resolutions.
      const previous = yield* applyNodeViewResourcesTx({
        tx,
        sessionDefinition: definition,
        delivery,
        rows,
      });
      if (discardPending) {
        tx.delete(commands).run();
      } else if (replaceCheckpoint) {
        tx.delete(commands).where(isNotNull(commands.aggregateIndex)).run();
      }
      for (const coverage of allocations) {
        const resolution = coverage.resolution;
        tx.update(commands)
          .set({
            inverseOperations: null,
            nodeId: coverage.nodeId,
            nodeIndex: coverage.nodeIndex,
            pushIndex: coverage.pushIndex,
            ...(resolution === null
              ? {}
              : {
                  aggregateIndex: resolution.aggregateIndex,
                  failure: yield* Schema.encodeEffect(
                    table.codec.fields.failure,
                  )(resolution.failure).pipe(
                    mapParseError({
                      code: 'session-snapshot-receipt-invalid',
                      prefix: 'Invalid Aggregate command failure',
                    }),
                  ),
                }),
          })
          .where(eq(commands.sessionIndex, coverage.sessionIndex))
          .run();
      }
      const metadata = {
        sessionId,
        lastSessionIndex: before?.lastSessionIndex ?? 0,
        afterNodeIndex: delivery.nodeIndex,
        aggregateIndex: checkpoint.aggregateIndex,
        dispositionChainHash: checkpoint.dispositionChainHash,
      };
      tx.delete(metadataTable).run();
      tx.insert(metadataTable).values(metadata).run();

      // 4 — Connected views include retained predictions. Standalone views contain
      // only committed rows, so retention alone never retires a local prediction.
      let predictions = uncovered;
      if (standalone) {
        const resolved = new Set(
          allocations
            .filter(entry => entry.resolution !== null)
            .map(entry => entry.sessionIndex),
        );
        predictions = rows.filter(
          row => row.aggregateIndex === null && !resolved.has(row.sessionIndex),
        );
      }
      yield* replayLocalAggregateCommandsTx({
        standalone,
        tx,
        definition,
        rows: predictions,
        sessionId,
        aggregateId: delivery.identity.aggregateId,
        claims: delivery.identity.claims,
      });
      yield* replaceNodeViewRowChangesTx({
        tx,
        models: definition.models,
        before: previous,
      });
      return { ...metadata, ...progress };
    })(db);
  })(props);
}
