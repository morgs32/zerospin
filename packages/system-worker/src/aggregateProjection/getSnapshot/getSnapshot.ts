import { AggregateSessionSnapshotSchema } from '@zerospin/core/aggregateSession/AggregateActorCommandSchema/AggregateActorCommandSchema';
import type { IDb } from '@zerospin/core/drizzle/types';
import { System } from '@zerospin/core/system/System';
import { getByKeyOrThrow } from '@zerospin/core/utils/getByKeyOrThrow';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import { env } from 'cloudflare:workers';
import { eq } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { isEqual } from 'es-toolkit';

import { genesisDispositionChainHash } from '../../aggregateDispositionChainHash/aggregateDispositionChainHash.js';
import { getLocalAggregateActorVersionChain } from '../../ownerOperations/releaseRepoNamespaces.js';
import { matchesProjection } from '../../projection/actorProjection.js';
import { aggregateProjectionDbConfig } from '../aggregateProjectionDbConfig.js';
import {
  resolveAggregateProjectionView,
  type IAggregateProjectionKey,
} from '../resolveAggregateProjectionView.js';
import type { IAggregateActorProjectionSnapshotRequest } from '../types.js';

import { readSelectedResourcesAndCheckpoint } from './readSelectedResourcesAndCheckpoint.js';

type ISnapshotProps = {
  db: IDb;
  publishExposedCommandsThrough: (
    aggregateIndex: number,
  ) => Effect.Effect<void, unknown>;
};

/*
 * An Aggregate Actor snapshot joins selected rows and private Node progress
 * at a single committed projection position.
 *
 * 1. Check the requested Actor, Aggregate address and exposed identity fields.
 * 2. Capture the selected resources and checkpoint together.
 * 3. Publish through the capture and verify its retained hash.
 * 4. Bound private results by the same position.
 */
export const getSnapshot = Effect.fn('AggregateProjection.getSnapshot')(
  function* (
    props: ISnapshotProps & {
      key: Extract<IAggregateProjectionKey, { actorName: string }>;
      requested: IAggregateActorProjectionSnapshotRequest;
    },
  ) {
    // 1 — The Repo key fixes the projection. The full identity binds private results.
    const { db, key, requested, publishExposedCommandsThrough } = props;
    if (
      requested.aggregateId !== key.aggregateId ||
      requested.aggregateName !== key.aggregateName ||
      requested.actorName !== key.actorName ||
      requested.actorVersion !== key.actorVersion
    ) {
      return yield* makeZerospinError({
        code: 'projection-state-owner-mismatch',
        message: 'State request does not match the bound view',
      });
    }

    const system = yield* System;
    const aggregateRegistry = yield* getByKeyOrThrow({
      record: system.aggregates,
      key: key.aggregateName,
      recordKind: 'aggregates',
    });
    const aggregateRelease = yield* getByKeyOrThrow({
      record: aggregateRegistry.releases,
      key: key.aggregateVersion,
      recordKind: 'listed versions',
    });
    const readResources = yield* resolveAggregateProjectionView({
      key,
      aggregateRelease,
    });
    if (
      !('claims' in requested) ||
      !isEqual(requested.claims.projection, key.projection) ||
      !matchesProjection(key.projection, requested.claims.identity) ||
      requested.claims.aggregateId !== key.aggregateId
    ) {
      return yield* makeZerospinError('projection-state-identity-mismatch');
    }

    // 2 — Read both synchronously so no later command can relabel these resources.
    const { materializationHead } = aggregateProjectionDbConfig.schema;
    const { checkpoint, resources } = yield* readSelectedResourcesAndCheckpoint(
      Effect.sync(() => {
        const head = db
          .select()
          .from(materializationHead)
          .where(eq(materializationHead.singletonId, 1))
          .get();
        return {
          aggregateIndex: head?.aggregateIndex ?? 0,
          dispositionChainHash:
            head?.dispositionChainHash ?? genesisDispositionChainHash(),
        };
      }),
      () => readResources(db),
    );

    // 3 — History can advance while draining. Verify the captured position exactly.
    yield* publishExposedCommandsThrough(checkpoint.aggregateIndex).pipe(
      Effect.mapError(error =>
        makeZerospinError({
          code: 'projection-history-publication-failed',
          cause: String(error),
        }),
      ),
    );
    const history = yield* getLocalAggregateActorVersionChain({
      key,
    });
    const publishedCheckpoint = yield* Effect.promise(() =>
      history.getCheckpoint({ aggregateIndex: checkpoint.aggregateIndex }),
    ).pipe(Effect.flatMap(readRpcEnvelope));
    if (
      publishedCheckpoint.dispositionChainHash !==
      checkpoint.dispositionChainHash
    ) {
      return yield* makeZerospinError('projection-history-checkpoint-conflict');
    }

    // 4 — Without a Node there is no producer prefix to recover.
    const nodeId = requested.nodeId;
    const resolvedThrough =
      nodeId === null
        ? 0
        : yield* Effect.promise(() =>
            history.getResolvedThrough({
              nodeId,
              sessionName: requested.sessionName,
              actorName: requested.actorName,
              actorVersion: requested.actorVersion,
              claims: requested.claims,
              throughAggregateIndex: checkpoint.aggregateIndex,
            }),
          ).pipe(Effect.flatMap(readRpcEnvelope));
    return yield* Schema.decodeUnknownEffect(
      Schema.toType(AggregateSessionSnapshotSchema),
    )({
      environment: env.ZEROSPIN_ENVIRONMENT,
      aggregateId: key.aggregateId,
      aggregateName: key.aggregateName,
      aggregateVersion: key.aggregateVersion,
      ...checkpoint,
      resources,
      sessionName: requested.sessionName,
      actorName: requested.actorName,
      actorVersion: requested.actorVersion,
      claims: requested.claims,
      resolvedThrough,
    }).pipe(
      mapParseError({
        code: 'projection-state-invalid',
        prefix: 'Invalid Actor snapshot',
      }),
    );
  },
);
