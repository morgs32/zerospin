import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeZerospinError } from '@zerospin/error';
import { eq } from 'drizzle-orm';
import * as Effect from 'effect/Effect';

import { ServiceAgentVersionChains } from '../repoServices/ServiceAgentVersionChains.js';
import { genesisDispositionChainHash } from '../serviceDispositionChainHash/serviceDispositionChainHash.js';

import { readServiceAgentResources } from './readServiceAgentResources.js';
import {
  resolveServiceAgentView,
  type IServiceAgentProjectionKey,
} from './resolveServiceAgentView.js';
import { serviceAgentProjectionDbConfig } from './serviceAgentProjectionDbConfig.js';

/*
 * ServiceAgentVersionRepo provides the starting view for a backend Node.
 * The snapshot carries the selected checkpoint without Actor results.
 *
 * 1. Read the Agent selection at one committed Service position.
 * 2. Publish and verify the captured checkpoint.
 */
export const captureServiceAgentSnapshot = Effect.fn(
  'ServiceAgentProjection.captureSnapshot',
)(function* (props: {
  db: IDb;
  key: IServiceAgentProjectionKey;
  publishThrough: (serviceIndex: number) => Effect.Effect<void, unknown>;
}) {
  const { key, db, publishThrough } = props;
  const { agent } = yield* resolveServiceAgentView(key);

  // 1 — A concurrent delivery must not separate the resource read from the head.
  const captured = yield* makeTx('ServiceAgentProjection.captureSnapshotTx')(
    function* (tx: ITx) {
      const table = serviceAgentProjectionDbConfig.schema.materializationHead;
      const head = tx
        .select()
        .from(table)
        .where(eq(table.singletonId, 1))
        .get();
      const resources = yield* readServiceAgentResources({
        db: tx,
        agent,
      });
      return {
        serviceIndex: head?.serviceIndex ?? 0,
        dispositionChainHash:
          head?.dispositionChainHash ?? genesisDispositionChainHash(),
        resources,
      };
    },
  )(db);

  // 2 — Publication can move past this position before the Node subscribes.
  yield* publishThrough(captured.serviceIndex).pipe(
    Effect.mapError(error =>
      makeZerospinError({
        code: 'projection-history-publication-failed',
        cause: String(error),
      }),
    ),
  );
  const history = yield* (yield* ServiceAgentVersionChains).getRepo({ key });
  const published = yield* Effect.promise(() =>
    history.getCheckpoint({ serviceIndex: captured.serviceIndex }),
  ).pipe(Effect.flatMap(readRpcEnvelope));
  if (
    published.serviceIndex !== captured.serviceIndex ||
    published.dispositionChainHash !== captured.dispositionChainHash
  ) {
    return yield* makeZerospinError('projection-history-checkpoint-conflict');
  }
  return {
    ...captured,
    serviceVersion: key.serviceVersion,
    agentVersion: key.agentVersion,
  };
});
