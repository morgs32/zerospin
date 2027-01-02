import { applyDeferredOperationTx } from '@zerospin/core/contracts/applyOperationTx';
import type { IEvaluatedServiceCommand } from '@zerospin/core/contracts/evaluatedServiceCommand';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { ITx } from '@zerospin/core/drizzle/types';
import { makeSelectedResourceDelta } from '@zerospin/core/models/reads/makeSelectedResourceDelta';
import type { IAnyServiceRelease } from '@zerospin/core/service/types';
import { resolveServiceActorVersion } from '@zerospin/core/serviceActor/getServiceActorVersion';
import { makeZerospinError } from '@zerospin/error';
import { sql } from 'drizzle-orm';

import { evaluateActorAtPosition } from '../projection/evaluateActorAtPosition.js';
import type { IServiceActorVersionKey } from '../ServiceActorVersionRepo/serviceActorVersionRepoName.js';
import {
  advanceDispositionChainHash,
  genesisDispositionChainHash,
} from '../serviceDispositionChainHash/serviceDispositionChainHash.js';

import { prepareServiceProjectionOccurrence } from './prepareServiceProjectionOccurrence.js';
import { readServiceResources } from './readServiceResources.js';
import { recordServiceSelectionChanges } from './recordServiceSelectionChanges.js';
import { serviceProjectionDbConfig } from './serviceProjectionDbConfig.js';

/** Commit ordered Actor effects, the net Session selection and its exact checkpoint together. */
export const applyEvaluatedCommandsTx = makeTx(
  'ServiceProjection.applyEvaluatedCommandsTx',
)(function* (
  tx: ITx,
  {
    rows,
    serviceRelease,
    key,
  }: {
    rows: readonly IEvaluatedServiceCommand[];
    serviceRelease: IAnyServiceRelease;
    key: IServiceActorVersionKey;
  },
) {
  const actor = yield* resolveServiceActorVersion(
    { [serviceRelease.version]: serviceRelease },
    key,
  );
  const { materializationHead } = serviceProjectionDbConfig.schema;
  const head = tx.select().from(materializationHead).get();
  const baseIndex = head?.serviceIndex ?? 0;
  let serviceIndex = baseIndex;
  let dispositionChainHash =
    head?.dispositionChainHash ?? genesisDispositionChainHash();
  let selectionDenied = head?.selectionDenied ?? false;
  const read = () =>
    readServiceResources(tx, serviceRelease, actor, key.identity);
  const before = selectionDenied ? [] : yield* read();
  tx.run(sql.raw('PRAGMA defer_foreign_keys = ON;'));

  // The Actor observes each occurrence in order, including failures with no owner operations.
  for (const input of rows) {
    const { command, operations } = yield* prepareServiceProjectionOccurrence({
      input,
      serviceRelease,
      key,
    });
    if (command.serviceIndex <= serviceIndex) {
      if (
        command.serviceIndex === serviceIndex &&
        command.dispositionChainHash !== dispositionChainHash
      ) {
        return yield* makeZerospinError(
          'service-projection-disposition-chain-hash-mismatch',
        );
      }
      continue;
    }
    if (command.serviceIndex !== serviceIndex + 1) {
      return yield* makeZerospinError('service-projection-result-index-gap');
    }
    const nextHash = advanceDispositionChainHash({
      previousDispositionChainHash: dispositionChainHash,
      serviceIndex: command.serviceIndex,
      commandId: command.id,
      outcome: command.outcome,
    });
    if (nextHash !== command.dispositionChainHash) {
      return yield* makeZerospinError(
        'service-projection-disposition-chain-hash-mismatch',
      );
    }
    for (const { operation, appliedAt } of operations) {
      yield* applyDeferredOperationTx({ tx, operation, appliedAt });
    }
    const authorization = yield* evaluateActorAtPosition({
      tx,
      release: serviceRelease,
      actor,
      command,
      identity: key.identity,
    });
    selectionDenied = authorization?._tag === 'ActorAccessDenied';
    serviceIndex = command.serviceIndex;
    dispositionChainHash = nextHash;
  }
  if (serviceIndex === baseIndex) return;

  // No Session resumes from an intermediate selection within this transaction.
  const after = selectionDenied ? [] : yield* read();
  const identities = new Set(
    after.map(resource => `${resource.modelName}\0${resource.id}`),
  );
  if (identities.size !== after.length) {
    return yield* makeZerospinError('service-projection-resource-conflict');
  }
  recordServiceSelectionChanges(
    tx,
    serviceIndex,
    makeSelectedResourceDelta({ before, after }),
  );
  const checkpoint = { serviceIndex, dispositionChainHash, selectionDenied };
  tx.insert(materializationHead)
    .values({ singletonId: 1, ...checkpoint })
    .onConflictDoUpdate({
      target: materializationHead.singletonId,
      set: checkpoint,
    })
    .run();
});
