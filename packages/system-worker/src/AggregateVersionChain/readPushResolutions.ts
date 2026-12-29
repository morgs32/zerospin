import type { IAggregatePushResolution } from '@zerospin/core/aggregateSession/AggregatePushResolutionSchema';
import type { IDb } from '@zerospin/core/drizzle/types';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import {
  makeZerospinError,
  mapParseError,
  prettyUnknownFailure,
} from '@zerospin/error';
import { and, asc, eq, gt } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { getAggregateChain } from '../AggregateChain/getAggregateChain.js';
import { validateAggregateSessionLock } from '../AggregateVersionRepo/authorizeAggregateSession/validateAggregateSessionLock.js';
import { getLocalAggregateVersionArchive } from '../ownerOperations/releaseRepoNamespaces.js';
import { requireAuthoredWorkerConfig } from '../workerConfiguration/workerConfiguration.js';

import { aggregateVersionChainDbConfig } from './aggregateVersionChainDbConfig.js';
import type { aggregateVersionChainName } from './aggregateVersionChainName.js';
import { readArchiveEnd } from './readArchiveEnd.js';
import {
  matchesPushBinding,
  PushResolutionRequest,
  resolveAggregatePushes,
} from './resolveAggregatePushes.js';

export interface IPushResolutionPage {
  resolutions: readonly IAggregatePushResolution[];
  through: number;
  hasMore: boolean;
}

/** The authenticated attachment supplies the producer. Only the cursors come from the Node. */
export const readPushResolutions = Effect.fn(
  'AggregateVersionChain.readPushResolutions',
)(function* (props: {
  key: typeof aggregateVersionChainName.keyCodec.Type;
  db: IDb<typeof aggregateVersionChainDbConfig>;
  activate: () => Promise<void>;
  request: typeof PushResolutionRequest.Type;
}) {
  const { key, db, activate } = props;
  const request = yield* Schema.decodeUnknownEffect(PushResolutionRequest)(
    props.request,
    { onExcessProperty: 'error' },
  ).pipe(
    mapParseError({
      code: 'aggregate-push-request-invalid',
      prefix: 'Invalid push recovery request',
    }),
  );
  const { nodeId, claims, aggregateSessionLock: lock } = request;
  const aggregateRelease =
    requireAuthoredWorkerConfig().system.aggregates[key.aggregateName]
      ?.releases[key.aggregateVersion];
  if (!aggregateRelease || !matchesPushBinding(key, request)) {
    return yield* makeZerospinError('aggregate-push-binding-mismatch');
  }
  yield* validateAggregateSessionLock({
    aggregateRelease,
    sessionName: lock.sessionName,
    aggregateSessionLock: lock,
  });
  const chain = yield* getAggregateChain({ key });
  const authorize = Effect.fn('AggregateVersionChain.authorizePushRecovery')(
    function* () {
      const registered = yield* Effect.tryPromise({
        try: () =>
          chain.registerNode({
            create: false,
            nodeId,
            claims,
            aggregateVersion: key.aggregateVersion,
            actorName: lock.origin.actorName,
            actorVersion: lock.origin.actorVersion,
            sessionName: lock.sessionName,
          }),
        catch: cause =>
          makeZerospinError({
            code: 'session-access-unavailable',
            cause: prettyUnknownFailure(cause),
          }),
      }).pipe(Effect.flatMap(readRpcEnvelope));
      if (!registered) {
        return yield* makeZerospinError('node-producer-not-registered');
      }
    },
  );
  yield* authorize();
  yield* Effect.promise(activate);

  const result = yield* readPublishedPushPage({ key, db, request });
  // Activation and Archive reads can both outlive access, even for an empty result.
  yield* authorize();
  return result;
});

const readPublishedPushPage = Effect.fn(
  'AggregateVersionChain.readPublishedPushPage',
)(function* (props: {
  key: typeof aggregateVersionChainName.keyCodec.Type;
  db: IDb<typeof aggregateVersionChainDbConfig>;
  request: typeof PushResolutionRequest.Type;
}) {
  const { key, db, request } = props;
  const { nodeId, afterPushIndex } = request;
  // Capture the published head and both candidate bounds before yielding to an Archive.
  const { historyHead, nodePushArchives } =
    aggregateVersionChainDbConfig.schema;
  const head = db.select().from(historyHead).get();
  if (!head) return yield* makeZerospinError('aggregate-history-missing');
  const through = Math.min(request.through, head.aggregateIndex);
  const [range, next] = db
    .select()
    .from(nodePushArchives)
    .where(
      and(
        eq(nodePushArchives.nodeId, nodeId),
        gt(nodePushArchives.lastPushIndex, afterPushIndex),
      ),
    )
    .orderBy(asc(nodePushArchives.lastPushIndex))
    .limit(2)
    .all();
  if (!range || range.firstAggregateIndex > through) {
    return { resolutions: [], through, hasMore: false };
  }
  if (range.firstPushIndex > afterPushIndex + 1) {
    return yield* makeZerospinError('aggregate-push-order-invalid');
  }
  const publishedEnd = Math.min(
    head.aggregateIndex,
    readArchiveEnd(db, range.firstAggregateIndex),
  );
  const archiveThrough = Math.min(through, publishedEnd);
  const archive = yield* getLocalAggregateVersionArchive({
    key: { ...key, firstAggregateIndex: range.firstAggregateIndex },
  });
  const page = yield* Effect.tryPromise({
    try: () =>
      archive.getNodePushPage({
        nodeId,
        afterPushIndex,
        lastPushIndex: range.lastPushIndex,
        through: archiveThrough,
      }),
    catch: cause =>
      makeZerospinError({
        code: 'aggregate-archive-transport-failed',
        cause: prettyUnknownFailure(cause),
      }),
  }).pipe(Effect.flatMap(readRpcEnvelope));
  const hasNextArchive =
    next !== undefined && next.firstAggregateIndex <= through;
  const entireRange = archiveThrough === publishedEnd;
  const end = afterPushIndex + page.commands.length;
  // A clipped page can stop early at H. A complete range must account for every published push.
  if (
    page.commands.length > 64 ||
    end > range.lastPushIndex ||
    (page.hasMore && (end === afterPushIndex || end === range.lastPushIndex)) ||
    (!page.hasMore && entireRange && end !== range.lastPushIndex) ||
    page.commands.some(
      command =>
        command.aggregateIndex < range.firstAggregateIndex ||
        command.aggregateIndex > archiveThrough,
    )
  ) {
    return yield* makeZerospinError('aggregate-history-missing');
  }
  const resolutions = yield* resolveAggregatePushes({
    key,
    request: { ...request, through },
    commands: page.commands,
  });
  if (resolutions.length !== page.commands.length) {
    return yield* makeZerospinError('aggregate-push-binding-mismatch');
  }
  return {
    resolutions,
    through,
    hasMore: page.hasMore || hasNextArchive,
  };
});
