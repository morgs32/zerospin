import type { IDb } from '@zerospin/core/drizzle/types';
import type { IServicePushResolution } from '@zerospin/core/serviceSession/ServicePushResolutionSchema';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import {
  makeZerospinError,
  mapParseError,
  prettyUnknownFailure,
} from '@zerospin/error';
import { and, asc, eq, gt } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { getLocalServiceVersionArchive } from '../ownerOperations/releaseRepoNamespaces.js';
import { validateServiceSessionLock } from '../ServiceAccessApi/authorize/authorizeServiceSession/validateServiceSessionLock/validateServiceSessionLock.js';
import { verifyServiceNode } from '../ServiceChain/verifyServiceNode.js';

import {
  matchesPushBinding,
  PushResolutionRequest,
  resolveServicePushes,
} from './resolveServicePushes.js';
import { serviceVersionChainDbConfig } from './serviceVersionChainDbConfig.js';
import type { serviceVersionChainName } from './serviceVersionChainName.js';

export interface IPushResolutionPage {
  resolutions: readonly IServicePushResolution[];
  through: number;
  hasMore: boolean;
}

/** The authenticated attachment supplies the producer. Only the cursors come from the Node. */
export const readPushResolutions = Effect.fn(
  'ServiceVersionChain.readPushResolutions',
)(function* (props: {
  key: typeof serviceVersionChainName.keyCodec.Type;
  db: IDb<typeof serviceVersionChainDbConfig>;
  activate: () => Promise<void>;
  archiveEnd: (serviceIndex: number) => number;
  request: typeof PushResolutionRequest.Type;
}) {
  const { key, db, activate } = props;
  const request = yield* Schema.decodeUnknownEffect(PushResolutionRequest)(
    props.request,
    { onExcessProperty: 'error' },
  ).pipe(
    mapParseError({
      code: 'service-push-request-invalid',
      prefix: 'Invalid push recovery request',
    }),
  );
  const { nodeId, claims, serviceSessionLock: lock } = request;
  if (!matchesPushBinding(key, request)) {
    return yield* makeZerospinError('service-push-binding-mismatch');
  }
  yield* validateServiceSessionLock({
    serviceName: key.serviceName,
    serviceVersion: key.serviceVersion,
    sessionName: lock.sessionName,
    serviceSessionLock: lock,
  });
  const authorize = () =>
    verifyServiceNode({
      ...key,
      nodeId,
      claims,
      actorName: lock.actorName,
      actorVersion: lock.actorVersion,
      sessionName: lock.sessionName,
    }).pipe(
      Effect.catchDefect(cause =>
        Effect.fail(
          makeZerospinError({
            code: 'session-access-unavailable',
            cause: prettyUnknownFailure(cause),
          }),
        ),
      ),
    );
  const registered = yield* authorize();
  if (!registered && request.afterPushIndex !== 0) {
    return yield* makeZerospinError('node-producer-not-registered');
  }
  yield* Effect.promise(activate);
  const result = yield* readPublishedPushPage({
    key,
    db,
    request,
    registered,
    archiveEnd: props.archiveEnd,
  });
  // Activation and Archive reads can both outlive access, even for an empty result.
  if (!(yield* authorize()) && registered) {
    return yield* makeZerospinError('node-producer-not-registered');
  }
  return result;
});

const readPublishedPushPage = Effect.fn(
  'ServiceVersionChain.readPublishedPushPage',
)(function* (props: {
  key: typeof serviceVersionChainName.keyCodec.Type;
  db: IDb<typeof serviceVersionChainDbConfig>;
  request: typeof PushResolutionRequest.Type;
  archiveEnd: (serviceIndex: number) => number;
  registered: boolean;
}) {
  const { key, db, request, registered, archiveEnd } = props;
  const { nodeId, afterPushIndex } = request;
  // Capture the published head and both candidate bounds before yielding to an Archive.
  const { historyHead, nodePushArchives } = serviceVersionChainDbConfig.schema;
  const head = db.select().from(historyHead).get();
  if (!head)
    return yield* makeZerospinError('service-version-history-head-missing');
  const through = Math.min(request.through, head.serviceIndex);
  if (!registered) return { resolutions: [], through, hasMore: false };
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
  if (!range || range.firstServiceIndex > through) {
    return { resolutions: [], through, hasMore: false };
  }
  if (range.firstPushIndex > afterPushIndex + 1) {
    return yield* makeZerospinError('service-push-order-invalid');
  }
  const publishedEnd = Math.min(
    head.serviceIndex,
    archiveEnd(range.firstServiceIndex),
  );
  const archiveThrough = Math.min(through, publishedEnd);
  const archive = yield* getLocalServiceVersionArchive({
    key: { ...key, firstServiceIndex: range.firstServiceIndex },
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
        code: 'service-version-archive-transport-failed',
        cause: prettyUnknownFailure(cause),
      }),
  }).pipe(Effect.flatMap(readRpcEnvelope));
  const hasNextArchive =
    next !== undefined && next.firstServiceIndex <= through;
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
        command.serviceIndex < range.firstServiceIndex ||
        command.serviceIndex > archiveThrough,
    )
  ) {
    return yield* makeZerospinError('service-version-archive-history-missing');
  }
  const resolutions = yield* resolveServicePushes({
    key,
    request: { ...request, through },
    commands: page.commands,
  });
  return {
    resolutions,
    through,
    hasMore: page.hasMore || hasNextArchive,
  };
});
