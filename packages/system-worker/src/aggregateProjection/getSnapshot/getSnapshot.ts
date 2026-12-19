import { getAggregateAgentRelease } from '@zerospin/core/agent/getAgentRelease';
import { AggregateSessionSnapshotSchema } from '@zerospin/core/aggregateSession/AggregateActorCommandSchema/AggregateActorCommandSchema';
import type { IDb } from '@zerospin/core/drizzle/types';
import { readSelectedResources } from '@zerospin/core/models/reads/readSelectedResources';
import { System } from '@zerospin/core/system/System';
import { getByKeyOrThrow } from '@zerospin/core/utils/getByKeyOrThrow';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import { env } from 'cloudflare:workers';
import { eq } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { genesisDispositionChainHash } from '../../aggregateDispositionChainHash/aggregateDispositionChainHash.js';
import { AggregateActorVersionChains } from '../../repoServices/AggregateActorVersionChains.js';
import { AggregateAgentVersionChains } from '../../repoServices/AggregateAgentVersionChains.js';
import {
  aggregateAgentProjectionDbConfig,
  aggregateProjectionDbConfig,
} from '../aggregateProjectionDbConfig.js';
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
 * 1. Check the requested Actor and user.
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

    // 1 — The Repo key fixes the projection. Full claims also bind private results.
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
    const view = yield* resolveAggregateProjectionView({
      key,
      aggregateRelease,
    });
    if (
      !('claims' in requested) ||
      requested.claims.userId !== key.userId ||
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
      () =>
        readSelectedResources({
          db,
          models: aggregateRelease.models,
          exposedModels: view.exposedModels,
          requireReferenceClosure: view.requireReferenceClosure,
          selections: view.selections,
          identity: view.selectionBindings,
        }),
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
    const history = yield* (yield* AggregateActorVersionChains).getRepo({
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

/*
 * The Agent Node installs only selected resources and the verified head.
 * Its producer starts separately on activation.
 *
 * 1. Capture the bound Agent selection and checkpoint.
 * 2. Verify the published position before returning the snapshot.
 */
export const getAgentSnapshot = Effect.fn(
  'AggregateProjection.getAgentSnapshot',
)(function* (
  props: ISnapshotProps & {
    key: Extract<IAggregateProjectionKey, { agentName: string }>;
  },
) {
  const { db, key, publishExposedCommandsThrough } = props;
  const system = yield* System;

  // 1 — The Agent release defines both readable models and row membership.
  const agent = getAggregateAgentRelease(system, key);

  const { materializationHead } = aggregateAgentProjectionDbConfig.schema;
  const { checkpoint, resources } = yield* readSelectedResourcesAndCheckpoint(
    Effect.sync(() => {
      const head = db.select().from(materializationHead).get();
      return {
        aggregateIndex: head?.aggregateIndex ?? 0,
        dispositionChainHash:
          head?.dispositionChainHash ?? genesisDispositionChainHash(),
      };
    }),
    () =>
      readSelectedResources({
        db,
        models: agent.db.models,
        exposedModels: agent.db.models,
        selections: agent.selections,
        requireReferenceClosure: false,
      }),
  );

  // 2 — The Node will subscribe after this exact position.
  yield* publishExposedCommandsThrough(checkpoint.aggregateIndex).pipe(
    Effect.mapError(error =>
      makeZerospinError({
        code: 'projection-history-publication-failed',
        cause: String(error),
      }),
    ),
  );
  const history = yield* (yield* AggregateAgentVersionChains).getRepo({ key });
  const publishedCheckpoint = yield* Effect.promise(() =>
    history.getCheckpoint({ aggregateIndex: checkpoint.aggregateIndex }),
  ).pipe(Effect.flatMap(readRpcEnvelope));
  if (
    publishedCheckpoint.dispositionChainHash !== checkpoint.dispositionChainHash
  ) {
    return yield* makeZerospinError('projection-history-checkpoint-conflict');
  }
  return {
    agentVersion: key.agentVersion,
    aggregateVersion: key.aggregateVersion,
    ...checkpoint,
    resources,
  };
});
