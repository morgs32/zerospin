import { makeZerospinError } from '@zerospin/error';
import { eq, inArray, isNotNull, isNull, or } from 'drizzle-orm';
import * as Effect from 'effect/Effect';

import type { ISessionId } from '../aggregateSession/types.ts';
import { makeTx } from '../drizzle/make/makeTx.ts';
import type { ITx } from '../drizzle/types.ts';
import {
  applyNodeViewResourcesTx,
  replaceNodeViewRowChangesTx,
} from '../Node/nodeViewRowChanges.ts';
import { reconcileNodeCoverage } from '../Node/reconcileNodeCoverage.ts';
import type { IServiceNodeDelivery } from '../Node/types.ts';
import {
  validateNodeDelivery,
  type IInstalledNodeView,
} from '../Node/validateNodeDelivery.ts';
import { hasServiceNodeCheckpoint } from '../ServiceNode/hasServiceNodeCheckpoint.ts';
import type { IServiceSessionReplayRequirements } from '../sessionExecution/requirements.ts';

import { replayLocalServiceCommandsTx } from './replayLocalServiceCommandsTx.ts';
import { serviceSessionRepoDbConfig } from './serviceSessionRepoTables.ts';
import type {
  IServiceSessionDefinition,
  IServiceSessionDrizzleDb,
} from './types.ts';

type IMetadata =
  typeof serviceSessionRepoDbConfig.schema.serviceSessionMetadata.$inferSelect;
type IInstalled = IInstalledNodeView<IServiceNodeDelivery>;
type IProps<D extends IServiceSessionDefinition = IServiceSessionDefinition> = {
  db: IServiceSessionDrizzleDb;
  definition: D;
  sessionId: ISessionId;
  discardPending?: boolean;
  replaceCheckpoint?: boolean;
  delivery: IServiceNodeDelivery;
  installed?: IInstalled;
};

export function installServiceNodeView<D extends IServiceSessionDefinition>(
  props: IProps<D> & {
    delivery: Extract<IServiceNodeDelivery, { _tag: 'Snapshot' }>;
  },
): Effect.Effect<
  IMetadata & IInstalled,
  unknown,
  IServiceSessionReplayRequirements<D>
>;
export function installServiceNodeView<D extends IServiceSessionDefinition>(
  props: IProps<D>,
): Effect.Effect<
  (IMetadata & IInstalled) | 'gap',
  unknown,
  IServiceSessionReplayRequirements<D>
>;
/*
 * Pass each successful installation back as installed for this attachment.
 * A gap leaves the Session untouched so the subscriber can request a new snapshot.
 * 1. Check the Service binding, generation and checkpoint.
 * 2. Match evidence to the original Session commands.
 * 3. Install the ServiceNode view and its progress in the same transaction.
 * 4. Replay uncovered originals and publish only net changes.
 */
export function installServiceNodeView(
  props: IProps,
): Effect.Effect<(IMetadata & IInstalled) | 'gap', unknown, unknown> {
  return Effect.fn('installServiceNodeView')(function* (
    props: IProps,
  ): Effect.fn.Return<(IMetadata & IInstalled) | 'gap', unknown, unknown> {
    const {
      db,
      definition,
      delivery,
      installed,
      discardPending = false,
      replaceCheckpoint = false,
      sessionId,
    } = props;
    return yield* makeTx('installServiceNodeView')(function* (tx: ITx) {
      const { commands, serviceSessionMetadata: metadataTable } =
        serviceSessionRepoDbConfig.schema;

      // 1 — A reset can replace progress. Ordinary views cannot rewind it.
      const checkpoint = delivery.metadata;
      if (
        !hasServiceNodeCheckpoint(checkpoint) ||
        delivery.identity.systemName !== definition.systemName ||
        delivery.identity.serviceName !== definition.serviceName ||
        delivery.identity.serviceVersion !== definition.serviceVersion ||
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
      const progress = yield* validateNodeDelivery({
        delivery,
        sessionId,
        installed,
        afterNodeIndex: before?.afterNodeIndex,
        discardPending,
        replaceCheckpoint,
      });
      if (progress === 'gap') return progress;
      if (
        !Number.isSafeInteger(checkpoint.serviceIndex) ||
        checkpoint.serviceIndex < 0 ||
        !/^[a-f0-9]{64}$/u.test(checkpoint.dispositionChainHash) ||
        (!discardPending &&
          !replaceCheckpoint &&
          before !== undefined &&
          (delivery.nodeIndex < before.afterNodeIndex ||
            checkpoint.serviceIndex < before.serviceIndex ||
            (delivery._tag === 'Delta' &&
              delivery.nodeIndex === delivery.afterNodeIndex &&
              checkpoint.serviceIndex !== before.serviceIndex) ||
            (checkpoint.serviceIndex === before.serviceIndex &&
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
                    isNull(commands.serviceIndex),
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
        checkpoint: checkpoint.serviceIndex,
        position: command => command.serviceIndex,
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
        tx.delete(commands).where(isNotNull(commands.serviceIndex)).run();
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
      const metadata = {
        lastSessionIndex: before?.lastSessionIndex ?? 0,
        afterNodeIndex: delivery.nodeIndex,
        serviceIndex: checkpoint.serviceIndex,
        dispositionChainHash: checkpoint.dispositionChainHash,
      };
      tx.delete(metadataTable).run();
      tx.insert(metadataTable).values(metadata).run();

      // 4 — Observers see only the committed view after local replay.
      yield* replayLocalServiceCommandsTx({
        tx,
        definition,
        rows: uncovered,
        encodedClaims: delivery.identity.claims,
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
