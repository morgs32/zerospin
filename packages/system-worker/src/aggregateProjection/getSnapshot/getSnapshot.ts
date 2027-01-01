import { AggregateSessionSnapshotSchema } from '@zerospin/core/aggregateSession/AggregateActorCommandSchema/AggregateActorCommandSchema';
import type { IDb } from '@zerospin/core/drizzle/types';
import { System } from '@zerospin/core/system/System';
import { getByKeyOrThrow } from '@zerospin/core/utils/getByKeyOrThrow';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { isEqual } from 'es-toolkit';

import type { IAggregateActorVersionKey } from '../../AggregateActorVersionRepo/aggregateActorVersionRepoName.js';
import { resolveAggregateProjectionView } from '../resolveAggregateProjectionView.js';
import type { IAggregateActorProjectionSnapshotRequest } from '../types.js';

import { readSelectedResourcesAndCheckpoint } from './readSelectedResourcesAndCheckpoint.js';

type IAggregateSnapshotCheckpoint = {
  aggregateIndex: number;
  dispositionChainHash: string;
  selectionDenied?: boolean;
};

/** Capture selected rows with the checkpoint of their materialized view. */
export const getSnapshot = Effect.fn('AggregateProjection.getSnapshot')(
  function* (props: {
    db: IDb;
    readOwnerHead: (db: IDb) => IAggregateSnapshotCheckpoint;
    key: IAggregateActorVersionKey;
    requested: IAggregateActorProjectionSnapshotRequest;
  }) {
    // 1 — The same verified identity owns selected rows and private results.
    const { db, key, requested } = props;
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

    const { checkpoint, resources } = yield* readSelectedResourcesAndCheckpoint(
      Effect.sync(() => props.readOwnerHead(db)),
      head => (head.selectionDenied ? Effect.succeed([]) : readResources(db)),
    );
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
      resolvedThrough: 0,
    }).pipe(
      mapParseError({
        code: 'projection-state-invalid',
        prefix: 'Invalid Actor snapshot',
      }),
    );
  },
);
