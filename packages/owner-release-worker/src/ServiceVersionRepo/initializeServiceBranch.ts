import type { IDb } from '@zerospin/core/drizzle/types';
import { visibleModels } from '@zerospin/core/models/selectionModels';
import { System } from '@zerospin/core/system/System';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { getLocalServiceVersionChain } from '@zerospin/system-worker/ownerOperations/releaseRepoNamespaces';
import { ServiceChains } from '@zerospin/system-worker/repoServices/ServiceChains';
import {
  importBranchPage,
  readBranchImport,
} from '@zerospin/system-worker/resourceBranch/importBranchPage';
import { stageBranchSchedules } from '@zerospin/system-worker/resourceBranch/stageBranchSchedules';
import { serviceVersionRepoDbConfig } from '@zerospin/system-worker/ServiceVersionRepo/serviceVersionRepoDbConfig';
import * as Effect from 'effect/Effect';

/**
 * ServiceVersionRepo keeps the startup gate closed until the imported resources
 * and inherited history share one inclusive checkpoint.
 *
 * 1. Resume the import from durable progress.
 * 2. Install the history boundary.
 * 3. Acknowledge the inherited prefix.
 */
export const initializeServiceBranch = Effect.fn(
  'ServiceVersionRepo.initializeServiceBranch',
)(function* (
  db: IDb,
  storage: Pick<DurableObjectStorage, 'sync'>,
  key: { systemId: string; serviceName: string; serviceVersion: number },
) {
  // 1 — Reserve the branch floor before requesting the first page. A retry
  // can resume either the resource stream or its final checkpoint.
  const release = (yield* System).services[key.serviceName]?.releases[
    key.serviceVersion
  ];
  if (release?.branchFrom === undefined) return;

  let progress = readBranchImport(db);
  if (progress.acknowledged) return;
  const chain = yield* (yield* ServiceChains).getRepo({ key });
  const { serviceVersion } = key;
  if (progress.cursor === null && progress.checkpoint === null) {
    yield* Effect.promise(() =>
      chain.beginServiceBranch({ serviceVersion }),
    ).pipe(Effect.flatMap(readRpcEnvelope));
  }
  while (progress.checkpoint === null) {
    const { cursor } = progress;
    const page = yield* Effect.promise(() =>
      chain.readServiceBranchPage({ serviceVersion, cursor }),
    ).pipe(Effect.flatMap(readRpcEnvelope));
    const staged = yield* stageBranchSchedules({
      db,
      terminal: page,
      ...(release.scheduledContracts
        ? { contracts: release.scheduledContracts }
        : {}),
      read: schedule =>
        Effect.promise(() =>
          chain.readServiceBranchPage({ serviceVersion, cursor, schedule }),
        ).pipe(Effect.flatMap(readRpcEnvelope)),
    }).pipe(
      Effect.as(true),
      Effect.catch(error =>
        error.code === 'branch-schedule-checkpoint-changed'
          ? Effect.succeed(false)
          : Effect.fail(error),
      ),
    );
    if (!staged) continue;
    importBranchPage(
      db,
      visibleModels(release),
      cursor,
      page,
      serviceVersionRepoDbConfig.schema.materializationHead.serviceIndex,
    );
    // A failed startup can reset the input gate. Confirm each page before the next RPC.
    yield* Effect.promise(() => storage.sync());
    progress = readBranchImport(db);
  }
  const checkpoint = progress.checkpoint;

  // 2 — The last resource page fixes the index and hash. ServiceVersionChain
  // checks both against published predecessor history.
  const history = yield* getLocalServiceVersionChain({ key });
  yield* Effect.promise(() =>
    history.initializeBranchHistory({
      caughtUpThrough: checkpoint.caughtUpThrough,
      dispositionChainHash: checkpoint.dispositionChainHash,
    }),
  ).pipe(Effect.flatMap(readRpcEnvelope));

  // 3 — Only now may ServiceChain release its compaction floor. A lost reply
  // repeats this acknowledgement without importing resources again.
  yield* Effect.promise(() =>
    chain.acknowledgeServiceBranch({
      serviceVersion,
      caughtUpThrough: checkpoint.caughtUpThrough,
    }),
  ).pipe(Effect.flatMap(readRpcEnvelope));
  db.update(serviceVersionRepoDbConfig.schema.branchImport)
    .set({ acknowledged: true })
    .run();
});
