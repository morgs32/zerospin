import type { IDb } from '@zerospin/core/drizzle/types';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import { eq } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { genesisDispositionChainHash } from '../../aggregateDispositionChainHash/aggregateDispositionChainHash.js';
import type { IFanoutQueue } from '../../makeFanoutQueue/makeFanoutQueue.js';
import { getAggregateVersionChain } from '../../ownerOperations/releaseRepoNamespaces.js';
import type { IResourceBranchCheckpoint } from '../../resourceBranch/resourceBranch.js';
import { requireAuthoredWorkerConfig } from '../../workerConfiguration/workerConfiguration.js';
import { aggregateVersionChainDbConfig } from '../aggregateVersionChainDbConfig.js';
import type { aggregateVersionChainNameUtils } from '../aggregateVersionChainName.js';

/** Adopt the published predecessor checkpoint before ordinary publication can append a suffix. */
export const initializeBranchHistory = Effect.fn(
  'AggregateVersionChain.initializeBranchHistory',
)(function* (props: {
  db: IDb<typeof aggregateVersionChainDbConfig>;
  key: Parameters<typeof aggregateVersionChainNameUtils.makeName>[0];
  checkpoint: IResourceBranchCheckpoint;
  actorFanout: Pick<IFanoutQueue, 'producerLease' | 'wake'>;
  agentFanout: Pick<IFanoutQueue, 'producerLease' | 'wake'>;
}) {
  const { db, key, actorFanout, agentFanout } = props;
  const { branchPoint, historyHead } = aggregateVersionChainDbConfig.schema;
  const checkpoint = yield* Schema.decodeUnknownEffect(
    Schema.Struct({
      caughtUpThrough: Schema.Number.check(
        Schema.isInt(),
        Schema.isGreaterThanOrEqualTo(0),
      ),
      dispositionChainHash: Schema.String.check(
        Schema.isPattern(/^[a-f0-9]{64}$/u),
      ),
    }),
  )(props.checkpoint, { onExcessProperty: 'error' }).pipe(
    mapParseError({
      code: 'aggregate-branch-checkpoint-invalid',
      prefix: 'Invalid Aggregate branch checkpoint',
    }),
  );
  const predecessorVersion =
    requireAuthoredWorkerConfig().system.aggregates[key.aggregateName]
      ?.releases[key.aggregateVersion]?.branchFrom?.version;
  if (
    predecessorVersion === undefined ||
    predecessorVersion >= key.aggregateVersion
  ) {
    return yield* makeZerospinError('aggregate-branch-predecessor-invalid');
  }
  const { caughtUpThrough, dispositionChainHash } = checkpoint;
  const stored = db.select().from(branchPoint).get();
  if (stored !== undefined) {
    if (
      stored.predecessorVersion !== predecessorVersion ||
      stored.caughtUpThrough !== caughtUpThrough ||
      stored.dispositionChainHash !== dispositionChainHash
    ) {
      return yield* makeZerospinError('aggregate-branch-checkpoint-mismatch');
    }
    return;
  }
  if (
    db.select().from(historyHead).where(eq(historyHead.singletonId, 1)).get()
      ?.aggregateIndex !== 0
  ) {
    return yield* makeZerospinError('aggregate-branch-checkpoint-mismatch');
  }
  let commandId: string | null = null;
  let expectedHash = genesisDispositionChainHash();
  if (caughtUpThrough > 0) {
    const predecessor = yield* getAggregateVersionChain({
      key: { ...key, aggregateVersion: predecessorVersion },
    });
    const command = yield* Effect.promise(() =>
      predecessor.getEvaluatedCommand({ aggregateIndex: caughtUpThrough }),
    ).pipe(Effect.flatMap(readRpcEnvelope));
    if (command?.aggregateIndex !== caughtUpThrough) {
      return yield* makeZerospinError({
        code: 'aggregate-predecessor-history-missing',
        extra: { retryable: true },
      });
    }
    expectedHash = command.dispositionChainHash;
    commandId = command.id;
  }
  if (dispositionChainHash !== expectedHash) {
    return yield* makeZerospinError('aggregate-branch-checkpoint-mismatch');
  }
  yield* actorFanout.producerLease;
  yield* agentFanout.producerLease;
  adoptBranchCheckpoint(db, {
    predecessorVersion,
    ...checkpoint,
    commandId,
  });
  yield* actorFanout.wake();
  yield* agentFanout.wake();
});

/** The first local archive starts immediately after the inclusive inherited prefix. */
function adoptBranchCheckpoint(
  db: IDb<typeof aggregateVersionChainDbConfig>,
  props: {
    predecessorVersion: number;
    caughtUpThrough: number;
    dispositionChainHash: string;
    commandId: string | null;
  },
) {
  const { archives, branchPoint, historyHead } =
    aggregateVersionChainDbConfig.schema;
  const {
    predecessorVersion,
    caughtUpThrough,
    dispositionChainHash,
    commandId,
  } = props;
  db.transaction(tx => {
    tx.insert(branchPoint)
      .values({
        singletonId: 1,
        predecessorVersion,
        caughtUpThrough,
        dispositionChainHash,
      })
      .run();
    tx.update(historyHead)
      .set({ aggregateIndex: caughtUpThrough, dispositionChainHash, commandId })
      .where(eq(historyHead.singletonId, 1))
      .run();
    tx.update(archives)
      .set({ firstAggregateIndex: caughtUpThrough + 1 })
      .where(eq(archives.firstAggregateIndex, 1))
      .run();
  });
}
