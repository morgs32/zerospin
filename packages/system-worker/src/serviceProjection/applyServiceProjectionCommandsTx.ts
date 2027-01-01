import { applyDeferredOperationTx } from '@zerospin/core/contracts/applyOperationTx';
import type { IEvaluatedServiceCommand } from '@zerospin/core/contracts/evaluatedServiceCommand';
import type { ITx } from '@zerospin/core/drizzle/types';
import { makeSelectedResourceDelta } from '@zerospin/core/models/reads/makeSelectedResourceDelta';
import type { IEncodedResourceShape } from '@zerospin/core/models/types';
import type { IAnyServiceRelease } from '@zerospin/core/service/types';
import { makeZerospinError } from '@zerospin/error';
import { eq, sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';

import {
  advanceDispositionChainHash,
  genesisDispositionChainHash,
} from '../serviceDispositionChainHash/serviceDispositionChainHash.js';

import { prepareServiceProjectionOccurrence } from './prepareServiceProjectionOccurrence.js';
import { serviceProjectionDbConfig } from './serviceProjectionDbConfig.js';

export type IServiceSelectedPublication = {
  serviceIndex: number;
  dispositionChainHash: string;
  id: IEvaluatedServiceCommand['id'];
  commandName: string;
  delta: ReturnType<typeof makeSelectedResourceDelta>;
};

/*
 * Service Actor and Agent projections share the evaluated operation order.
 * Each supplies the selection and the private progress to store with its delta.
 *
 * 1. Check capacity before modifying resources.
 * 2. Verify the next Service position and apply recorded operations.
 * 3. Compare the selected graphs and freeze the publication.
 * 4. Advance the checkpoint and comparison baseline.
 */
export function applyServiceProjectionCommandsTx<E, R>(
  tx: ITx,
  props: {
    rows: readonly IEvaluatedServiceCommand[];
    serviceRelease: IAnyServiceRelease;
    key: { serviceName: string; serviceVersion: number };
    observe?: (
      command: IEvaluatedServiceCommand,
    ) => Effect.Effect<boolean, E, R>;
    readResources: () => Effect.Effect<IEncodedResourceShape[], E, R>;
    publish: (
      output: IServiceSelectedPublication,
      command: IEvaluatedServiceCommand,
    ) => Effect.Effect<void, E, R>;
  },
) {
  const readResources = props.readResources.bind(props);
  const publish = props.publish.bind(props);
  const { rows, serviceRelease, key } = props;
  return Effect.gen(function* () {
    const { materializationHead, exposedCommandOutbox } =
      serviceProjectionDbConfig.schema;
    const head = tx
      .select()
      .from(materializationHead)
      .where(eq(materializationHead.singletonId, 1))
      .get();
    let cursor = head?.serviceIndex ?? 0;

    // 1 — A repeat needs no publication slot. Each new position needs one.
    const freshCount = new Set(
      rows
        .filter(row => row.serviceIndex > cursor)
        .map(row => row.serviceIndex),
    ).size;
    if (freshCount > 64) {
      return yield* makeZerospinError(
        'service-projection-publication-batch-too-large',
      );
    }
    const pendingCount =
      tx
        .select({ count: sql<number>`COUNT(*)` })
        .from(exposedCommandOutbox)
        .get()?.count ?? 0;
    if (pendingCount + freshCount > 64) {
      return yield* makeZerospinError(
        'service-projection-publication-backlog-full',
      );
    }
    let dispositionChainHash =
      head?.dispositionChainHash ?? genesisDispositionChainHash();
    let graph = head?.selectionDenied ? [] : yield* readResources();
    tx.run(sql.raw('PRAGMA defer_foreign_keys = ON;'));

    // 2 — Preparation preserves model order while leaving outgoing work to the owner.
    for (const input of rows) {
      const { command, operations } = yield* prepareServiceProjectionOccurrence(
        {
          input,
          serviceRelease,
          key,
        },
      );
      // ServiceVersionChain has fixed immutable evaluated command identity; committed positions cannot reapply resources.
      if (input.serviceIndex <= cursor) continue;
      if (input.serviceIndex !== cursor + 1) {
        return yield* makeZerospinError('service-projection-result-index-gap');
      }
      const nextHash = advanceDispositionChainHash({
        previousDispositionChainHash: dispositionChainHash,
        serviceIndex: input.serviceIndex,
        commandId: command.id,
        outcome: command.outcome,
      });
      if (nextHash !== command.dispositionChainHash) {
        return yield* makeZerospinError(
          'service-projection-disposition-chain-hash-mismatch',
        );
      }
      for (const { operation, appliedAt } of operations) {
        yield* applyDeferredOperationTx({
          tx,
          operation,
          appliedAt,
        });
      }

      const authorized = props.observe ? yield* props.observe(command) : true;

      // 3 — Denial clears the selection while keeping all materialized rows.
      // Regrant compares the full selection against the empty graph.
      const nextGraph = authorized ? yield* readResources() : [];
      const identities = new Set(
        nextGraph.map(resource => `${resource.modelName}\0${resource.id}`),
      );
      if (identities.size !== nextGraph.length) {
        return yield* makeZerospinError('service-projection-resource-conflict');
      }
      yield* publish(
        {
          serviceIndex: input.serviceIndex,
          dispositionChainHash: nextHash,
          id: command.id,
          commandName: command.commandName,
          delta: makeSelectedResourceDelta({
            before: graph,
            after: nextGraph,
          }),
        },
        command,
      );

      // 4 — The checkpoint must never skip an unsaved publication after recovery.
      tx.insert(materializationHead)
        .values({
          singletonId: 1,
          serviceIndex: input.serviceIndex,
          dispositionChainHash: nextHash,
          selectionDenied: !authorized,
        })
        .onConflictDoUpdate({
          target: materializationHead.singletonId,
          set: {
            serviceIndex: input.serviceIndex,
            dispositionChainHash: nextHash,
            selectionDenied: !authorized,
          },
        })
        .run();
      graph = nextGraph;
      cursor = input.serviceIndex;
      dispositionChainHash = nextHash;
    }
  });
}
