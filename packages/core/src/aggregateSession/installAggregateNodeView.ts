import { makeZerospinError } from '@zerospin/error';
import { eq, inArray, isNotNull, isNull, or } from 'drizzle-orm';
import * as Effect from 'effect/Effect';

import type { IAggregateNodeSnapshot } from '../AggregateNode/AggregateNode.ts';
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
  sessionId: ISessionId;
  discardPending?: boolean;
  replaceCheckpoint?: boolean;
} & (
  | { snapshot: IAggregateNodeSnapshot }
  | { delivery: IAggregateNodeDelivery; installed?: IInstalled }
);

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
  props: IProps<D> & { delivery: IAggregateNodeDelivery },
): Effect.Effect<
  (IMetadata & IInstalled) | 'gap',
  unknown,
  IAggregateSessionReplayRequirements<D>
>;
export function installAggregateNodeView<D extends IAggregateSessionDefinition>(
  props: IProps<D> & { snapshot: IAggregateNodeSnapshot },
): Effect.Effect<IMetadata, unknown, IAggregateSessionReplayRequirements<D>>;

/*
 * Pass each successful installation back as installed for this attachment.
 * A gap leaves the Session untouched so the subscriber can request a new snapshot.
 * 1. Check the Aggregate binding, generation and checkpoint.
 * 2. Match evidence to the original Session commands.
 * 3. Install the AggregateNode view and its progress in the same transaction.
 * 4. Replay uncovered originals and publish only net changes.
 */
export function installAggregateNodeView(
  props: IProps,
): Effect.Effect<IMetadata | 'gap', unknown, unknown> {
  return Effect.fn('installAggregateNodeView')(function* (
    props: IProps,
  ): Effect.fn.Return<IMetadata | 'gap', unknown, unknown> {
    const {
      db,
      definition,
      discardPending = false,
      replaceCheckpoint = false,
      sessionId,
    } = props;
    const delivery =
      'delivery' in props
        ? props.delivery
        : { ...props.snapshot, _tag: 'Snapshot' as const, generation: 0 };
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
        installed: 'delivery' in props ? props.installed : undefined,
        afterNodeIndex: before?.afterNodeIndex,
        discardPending,
        replaceCheckpoint,
      });
      if (progress === 'gap') return progress;
      if (
        !Number.isSafeInteger(checkpoint.aggregateIndex) ||
        checkpoint.aggregateIndex < 0 ||
        !/^[a-f0-9]{64}$/u.test(checkpoint.dispositionChainHash) ||
        (!discardPending &&
          !replaceCheckpoint &&
          before !== undefined &&
          (delivery.nodeIndex < before.afterNodeIndex ||
            checkpoint.aggregateIndex < before.aggregateIndex ||
            (delivery._tag === 'Delta' &&
              delivery.nodeIndex === delivery.afterNodeIndex &&
              checkpoint.aggregateIndex !== before.aggregateIndex) ||
            (checkpoint.aggregateIndex === before.aggregateIndex &&
              checkpoint.dispositionChainHash !== before.dispositionChainHash)))
      ) {
        return yield* makeZerospinError('session-snapshot-checkpoint-conflict');
      }

      // 2 — A delta carries only new evidence. Keep completed history off the ordinary read path.
      const requested = delivery.commandCoverage.map(
        entry => entry.sessionIndex,
      );
      const rows = discardPending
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
      const { allocations, uncovered } = yield* reconcileNodeCoverage({
        rows,
        delivery,
        sessionId,
        replaceCheckpoint,
        checkpoint: checkpoint.aggregateIndex,
        position: command => command.aggregateIndex,
      });

      // 3 — A covered prediction now belongs to the Node, even when the delta is empty.
      const previous = yield* applyNodeViewResourcesTx({
        tx,
        models: definition.models,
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
                  failure:
                    resolution.failure === null
                      ? null
                      : JSON.stringify(resolution.failure),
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

      // 4 — Observers see only the committed view after local replay.
      yield* replayLocalAggregateCommandsTx({
        tx,
        definition,
        rows: uncovered,
        sessionId,
        aggregateId: delivery.identity.aggregateId,
        claims: delivery.identity.claims,
      });
      yield* replaceNodeViewRowChangesTx({
        tx,
        models: definition.models,
        before: previous,
      });
      return 'delivery' in props ? { ...metadata, ...progress } : metadata;
    })(db);
  })(props);
}
