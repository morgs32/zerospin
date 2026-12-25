import type { IDb } from '@zerospin/core/drizzle/types';
import { System } from '@zerospin/core/system/System';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { bindRepoNamespace } from '@zerospin/system-worker/makeDORepo/bindRepoNamespace';
import { getLocalServiceVersionChain } from '@zerospin/system-worker/ownerOperations/releaseRepoNamespaces';
import {
  importBranchPage,
  readBranchImport,
} from '@zerospin/system-worker/resourceBranch/importBranchPage';
import type { IResourceBranchCursor } from '@zerospin/system-worker/resourceBranch/resourceBranch';
import { serviceChainNameUtils } from '@zerospin/system-worker/ServiceChain/serviceChainName';
import { serviceVersionRepoDbConfig } from '@zerospin/system-worker/ServiceVersionRepo/serviceVersionRepoDbConfig';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';

const getServiceChain = bindRepoNamespace(
  serviceChainNameUtils,
  'SERVICE_CHAIN',
);

const openBranch = Effect.fn('ServiceVersionRepo.openBranch')(function* (key: {
  systemId: string;
  serviceName: string;
  serviceVersion: number;
}) {
  const issuer = env.ZEROSPIN_HOSTED_RELEASE_RPC;
  if (issuer !== undefined) {
    return yield* Effect.acquireRelease(
      Effect.promise(() => issuer.getReleaseRpc()),
      rpc => Effect.sync(() => rpc[Symbol.dispose]()),
    );
  }
  const chain = yield* getServiceChain({ key });
  const { serviceVersion } = key;
  return {
    beginServiceBranch: () => chain.beginServiceBranch({ serviceVersion }),
    readServiceBranchPage: (cursor: IResourceBranchCursor | null) =>
      chain.readServiceBranchPage({ serviceVersion, cursor }),
    acknowledgeServiceBranch: (caughtUpThrough: number) =>
      chain.acknowledgeServiceBranch({ serviceVersion, caughtUpThrough }),
  };
});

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
  const branch = yield* openBranch(key);
  if (progress.cursor === null && progress.checkpoint === null) {
    yield* Effect.promise(() => branch.beginServiceBranch()).pipe(
      Effect.flatMap(readRpcEnvelope),
    );
  }
  while (progress.checkpoint === null) {
    const { cursor } = progress;
    const page = yield* Effect.promise(() =>
      branch.readServiceBranchPage(cursor),
    ).pipe(Effect.flatMap(readRpcEnvelope));
    importBranchPage(
      db,
      release.models,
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
    branch.acknowledgeServiceBranch(checkpoint.caughtUpThrough),
  ).pipe(Effect.flatMap(readRpcEnvelope));
  db.update(serviceVersionRepoDbConfig.schema.branchImport)
    .set({ acknowledged: true })
    .run();
}, Effect.scoped);
