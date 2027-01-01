import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import type { IServiceSessionLock } from '@zerospin/core/serviceSession/ServiceSessionLockSchema';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import { env } from 'cloudflare:workers';
import { eq } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { isEqual } from 'es-toolkit';

import { validateServiceSessionLock } from '../ServiceAccessApi/authorize/authorizeServiceSession/validateServiceSessionLock/validateServiceSessionLock.js';
import { getServiceActorChain } from '../ServiceActorChain/getServiceActorChain.js';
import type { IServiceActorVersionKey } from '../ServiceActorExposedArchive/serviceActorArchive.js';
import { genesisDispositionChainHash } from '../serviceDispositionChainHash/serviceDispositionChainHash.js';

import { readServiceResources } from './readServiceResources.js';
import { serviceProjectionDbConfig } from './serviceProjectionDbConfig.js';

export type IServiceSnapshotRequest = Readonly<{
  serviceSessionLock: IServiceSessionLock;
  claims: Readonly<Record<string, unknown>>;
  sessionName: string;
  nodeId: string | null;
  initializedThrough?: number;
}>;
/*
 * ServiceActorVersionRepo serves a snapshot that the Node can resume
 * from even if new history arrives during publication.
 *
 * 1. Verify the session selection and claims.
 * 2. Capture the committed resources and checkpoint.
 * 3. Verify publication through the captured index.
 * 4. Read private progress through that index.
 */
export const captureServiceSnapshot = Effect.fn(
  'ServiceProjection.captureSnapshot',
)(function* (
  props: {
    db: IDb;
    key: IServiceActorVersionKey;
    request: IServiceSnapshotRequest;
  } & (
    | {
        publishThrough?: never;
        readOwnerHead: (db: IDb) => {
          serviceIndex: number;
          dispositionChainHash: string;
        };
      }
    | {
        readOwnerHead?: never;
        publishThrough: (serviceIndex: number) => Effect.Effect<void, unknown>;
      }
  ),
) {
  // 1 — Check the exact Session lock independently of the Repo identity.
  const { key, db, request, readOwnerHead, publishThrough } = props;
  if (
    request.serviceSessionLock.actorName !== key.actorName ||
    request.serviceSessionLock.actorVersion !== key.actorVersion ||
    request.serviceSessionLock.sessionName !== request.sessionName
  ) {
    return yield* makeZerospinError('projection-state-identity-mismatch');
  }
  const admitted = yield* validateServiceSessionLock({
    serviceName: key.serviceName,
    serviceVersion: key.serviceVersion,
    sessionName: request.sessionName,
    serviceSessionLock: request.serviceSessionLock,
  });
  if (!isEqual(key.identity, request.claims.identity)) {
    return yield* makeZerospinError('projection-state-identity-mismatch');
  }
  if (!admitted.actor.claimsSchema) {
    return yield* makeZerospinError('projection-state-identity-mismatch');
  }
  yield* Schema.decodeUnknownEffect(admitted.actor.claimsSchema)(
    request.claims,
    { onExcessProperty: 'error' },
  ).pipe(
    mapParseError({
      code: 'service-session-claims-invalid',
      prefix: 'Invalid admitted service claims',
    }),
  );
  const claims = request.claims;

  // 2 — Filter to admitted models inside the same read as the head.
  const captured = yield* makeTx('ServiceProjection.captureSnapshotTx')(
    function* (tx: ITx) {
      const ownerHead = readOwnerHead?.(tx);
      const table = serviceProjectionDbConfig.schema.materializationHead;
      const state =
        ownerHead === undefined
          ? tx.select().from(table).where(eq(table.singletonId, 1)).get()
          : undefined;
      const resources = state?.selectionDenied
        ? []
        : (yield* readServiceResources(
            tx,
            admitted.serviceRelease,
            admitted.actor,
            key.identity,
          )).filter(resource =>
            Object.hasOwn(
              admitted.serviceSessionLock.models,
              resource.modelName,
            ),
          );
      if (ownerHead !== undefined) return { ...ownerHead, resources };
      const materializationHead = {
        serviceIndex: state?.serviceIndex ?? 0,
        dispositionChainHash:
          state?.dispositionChainHash ?? genesisDispositionChainHash(),
      };
      return { ...materializationHead, resources };
    },
  )(db);

  // 3 — A stateless read has no Actor history or Node prefix to recover.
  let resolvedThrough = 0;
  if (publishThrough) {
    yield* publishThrough(captured.serviceIndex).pipe(
      Effect.mapError(error =>
        makeZerospinError({
          code: 'projection-history-publication-failed',
          cause: String(error),
        }),
      ),
    );
    const history = yield* getServiceActorChain({ key });
    const published = yield* Effect.promise(() =>
      history.getCheckpoint({ sourceKey: key, index: captured.serviceIndex }),
    ).pipe(Effect.flatMap(readRpcEnvelope));
    if (
      published.ownerIndex !== captured.serviceIndex ||
      published.dispositionChainHash !== captured.dispositionChainHash
    ) {
      return yield* makeZerospinError('projection-history-checkpoint-conflict');
    }

    // 4 — Only consecutive pushes for this Session and its full verified identity count.
    const { nodeId } = request;
    if (nodeId !== null) {
      resolvedThrough = yield* Effect.promise(() =>
        history.getResolvedThrough({
          sourceKey: key,
          nodeId,
          sessionName: request.sessionName,
          throughIndex: captured.serviceIndex,
        }),
      ).pipe(Effect.flatMap(readRpcEnvelope));
    }
  }
  return {
    environment: env.ZEROSPIN_ENVIRONMENT,
    ...captured,
    resolvedThrough,
    actorName: key.actorName,
    actorVersion: key.actorVersion,
    serviceName: key.serviceName,
    serviceVersion: key.serviceVersion,
    sessionName: request.sessionName,
    claims,
  };
});
