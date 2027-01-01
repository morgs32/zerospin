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

import { getAggregateActorChain } from '../../AggregateActorChain/getAggregateActorChain.js';
import type { IAggregateActorVersionKey } from '../../AggregateActorExposedArchive/aggregateActorArchive.js';
import { genesisDispositionChainHash } from '../../aggregateDispositionChainHash/aggregateDispositionChainHash.js';
import { aggregateProjectionDbConfig } from '../aggregateProjectionDbConfig.js';
import { resolveAggregateProjectionView } from '../resolveAggregateProjectionView.js';
import type { IAggregateActorProjectionSnapshotRequest } from '../types.js';

import { readSelectedResourcesAndCheckpoint } from './readSelectedResourcesAndCheckpoint.js';

type IAggregateSnapshotCheckpoint = {
  aggregateIndex: number;
  dispositionChainHash: string;
};

type ISnapshotProps = { db: IDb } & (
  | {
      readOwnerHead: (db: IDb) => IAggregateSnapshotCheckpoint;
      publishExposedCommandsThrough?: never;
    }
  | {
      readOwnerHead?: never;
      publishExposedCommandsThrough: (
        aggregateIndex: number,
      ) => Effect.Effect<void, unknown>;
    }
);

/*
 * An Aggregate Actor snapshot joins selected rows and private Node progress
 * at a single committed projection position.
 *
 * 1. Check the requested Actor, Aggregate address and full verified identity.
 * 2. Capture the selected resources and checkpoint together.
 * 3. Publish through the capture and verify its retained hash.
 * 4. Bound private results by the same position.
 */
export const getSnapshot = Effect.fn('AggregateProjection.getSnapshot')(
  function* (
    props: ISnapshotProps & {
      key: IAggregateActorVersionKey;
      requested: IAggregateActorProjectionSnapshotRequest;
    },
  ) {
    // 1 — The same verified identity owns selected rows and private results.
    const { db, key, requested, readOwnerHead, publishExposedCommandsThrough } =
      props;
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
      !isEqual(requested.claims.identity, key.identity) ||
      requested.claims.aggregateId !== key.aggregateId
    ) {
      return yield* makeZerospinError('projection-state-identity-mismatch');
    }

    // 2 — Read both synchronously so no later command can relabel these resources.
    const { materializationHead } = aggregateProjectionDbConfig.schema;
    const { checkpoint, resources } = yield* readSelectedResourcesAndCheckpoint(
      Effect.sync(() => {
        if (readOwnerHead) {
          return { ...readOwnerHead(db), selectionDenied: false };
        }
        const head = db
          .select()
          .from(materializationHead)
          .where(eq(materializationHead.singletonId, 1))
          .get();
        return {
          aggregateIndex: head?.aggregateIndex ?? 0,
          dispositionChainHash:
            head?.dispositionChainHash ?? genesisDispositionChainHash(),
          selectionDenied: head?.selectionDenied ?? false,
        };
      }),
      head => (head.selectionDenied ? Effect.succeed([]) : readResources(db)),
    );

    // 3 — A stateless read has no Actor history or Node prefix to recover.
    let resolvedThrough = 0;
    if (publishExposedCommandsThrough) {
      yield* publishExposedCommandsThrough(checkpoint.aggregateIndex).pipe(
        Effect.mapError(error =>
          makeZerospinError({
            code: 'projection-history-publication-failed',
            cause: String(error),
          }),
        ),
      );
      const history = yield* getAggregateActorChain({
        key,
      });
      const publishedCheckpoint = yield* Effect.promise(() =>
        history.getCheckpoint({
          sourceKey: key,
          index: checkpoint.aggregateIndex,
        }),
      ).pipe(Effect.flatMap(readRpcEnvelope));
      if (
        publishedCheckpoint.ownerIndex !== checkpoint.aggregateIndex ||
        publishedCheckpoint.dispositionChainHash !==
          checkpoint.dispositionChainHash
      ) {
        return yield* makeZerospinError(
          'projection-history-checkpoint-conflict',
        );
      }

      // 4 — Without a Node there is no producer prefix to recover.
      const nodeId = requested.nodeId;
      if (nodeId !== null) {
        resolvedThrough = yield* Effect.promise(() =>
          history.getResolvedThrough({
            nodeId,
            sessionName: requested.sessionName,
            sourceKey: key,
            throughIndex: checkpoint.aggregateIndex,
          }),
        ).pipe(Effect.flatMap(readRpcEnvelope));
      }
    }
    return yield* Schema.decodeUnknownEffect(
      Schema.toType(AggregateSessionSnapshotSchema),
    )({
      environment: env.ZEROSPIN_ENVIRONMENT,
      aggregateId: key.aggregateId,
      aggregateName: key.aggregateName,
      aggregateVersion: key.aggregateVersion,
      aggregateIndex: checkpoint.aggregateIndex,
      dispositionChainHash: checkpoint.dispositionChainHash,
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
