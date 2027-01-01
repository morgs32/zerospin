import {
  ensureZerospinError,
  makeZerospinError,
  mapParseError,
  type IZerospinError,
  type IZerospinErrorJson,
} from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import type { IAdmittedAggregateCommand } from '../AggregateChain/types.js';
import { PreparedAggregateReplayPayloadSchema } from '../AggregateVersionRepo/utils/resolveAggregateExecution.js';
import { findReplayContractVersion } from '../ownerOperations/findReplayContractVersion.js';
import { getEmittingSystemSpec } from '../ownerOperations/getEmittingSystemSpec.js';

import {
  AggregateReplayAdapterRequestSchema,
  type IAggregateReplayAdapterRequest,
} from './AggregateReplayAdapterRequestSchema.js';
import type { IAggregateReplaySourceRequest } from './prepareAggregateReplaySource.js';

export type ICallAggregateReplaySourceAdapter = (
  request: IAggregateReplaySourceRequest,
  signal: AbortSignal,
) => Promise<unknown>;

/** Resolve both the replay input and its source release from the Chain's finalized history. */
export const dispatchAggregateReplayAdapter = Effect.fn(
  'AggregateChain.dispatchAggregateReplayAdapter',
)(function* (props: {
  request: IAggregateReplayAdapterRequest;
  key: { systemId: string; aggregateName: string; aggregateId: string };
  readFinalizedCommand: (
    aggregateIndex: number,
  ) => Effect.Effect<
    IAdmittedAggregateCommand | null,
    IZerospinError | IZerospinErrorJson
  >;
  callSourceAdapter: ICallAggregateReplaySourceAdapter | undefined;
}) {
  const { key, readFinalizedCommand, callSourceAdapter } = props;
  const request = yield* Schema.decodeUnknownEffect(
    AggregateReplayAdapterRequestSchema,
  )(props.request, { onExcessProperty: 'error' }).pipe(
    mapParseError({
      code: 'aggregate-replay-adapter-request-invalid',
      prefix: 'Invalid Aggregate replay adapter request',
    }),
  );
  if (
    request.systemId !== key.systemId ||
    request.aggregateName !== key.aggregateName ||
    request.aggregateId !== key.aggregateId
  ) {
    return yield* makeZerospinError('aggregate-command-identity-mismatch');
  }
  const command = yield* readFinalizedCommand(request.aggregateIndex);
  if (
    command === null ||
    command.origin === 'subscription' ||
    command.outcome === null
  ) {
    return yield* makeZerospinError(
      'aggregate-replay-finalized-command-unavailable',
    );
  }
  if (
    command.aggregateIndex !== request.aggregateIndex ||
    command.id !== request.commandId ||
    command.aggregateName !== key.aggregateName ||
    command.aggregateId !== key.aggregateId
  ) {
    return yield* makeZerospinError('aggregate-command-identity-mismatch');
  }
  if (request.receivingAggregateVersion === command.aggregateVersion) {
    return yield* makeZerospinError('aggregate-replay-adapter-binding-invalid');
  }
  const system = yield* getEmittingSystemSpec({
    aggregateName: command.aggregateName,
    aggregateVersion: request.receivingAggregateVersion,
  }).pipe(
    Effect.mapError(error =>
      error.code === 'system-spec-not-accepted'
        ? makeZerospinError('aggregate-replay-adapter-binding-invalid')
        : error,
    ),
  );
  const registry = system.aggregates[command.aggregateName];
  const receivingRelease =
    registry?.releases[request.receivingAggregateVersion];
  if (!registry || !receivingRelease) {
    return yield* makeZerospinError('aggregate-replay-adapter-binding-invalid');
  }
  if (callSourceAdapter === undefined) {
    return yield* makeZerospinError(
      'aggregate-replay-adapter-source-unavailable',
    );
  }

  const sourceRequest: IAggregateReplaySourceRequest = {
    command,
    receivingActorVersion:
      'actorName' in command
        ? (receivingRelease.actors[command.actorName] ?? null)
        : null,
    receivingContractVersion: findReplayContractVersion(
      registry,
      receivingRelease,
      command,
    ),
    ...(request.receivingIdentity === undefined
      ? {}
      : { receivingIdentity: request.receivingIdentity }),
  };
  const needsReceivingIdentity =
    'actorName' in command &&
    command.actorAccess?._tag === 'Authorized' &&
    sourceRequest.receivingActorVersion !== null &&
    sourceRequest.receivingActorVersion > command.actorVersion &&
    sourceRequest.receivingContractVersion !== null &&
    sourceRequest.receivingContractVersion < command.contractVersion;
  if (request.receivingIdentity !== undefined && !needsReceivingIdentity) {
    return yield* makeZerospinError('aggregate-replay-adapter-binding-invalid');
  }
  // The caller's deadline does not cancel Durable Object RPC. Bound the source
  // call independently so a delayed source cannot hold this invocation open.
  const response = yield* Effect.tryPromise({
    try: signal => callSourceAdapter(sourceRequest, signal),
    catch: error =>
      ensureZerospinError({
        code: 'aggregate-replay-adapter-source-failed',
        error,
      }),
  }).pipe(
    Effect.timeoutOrElse({
      duration: '3 seconds',
      orElse: () =>
        Effect.fail(
          makeZerospinError('aggregate-replay-adapter-source-timeout'),
        ),
    }),
  );
  const prepared = yield* Schema.decodeUnknownEffect(
    PreparedAggregateReplayPayloadSchema,
  )(response, { onExcessProperty: 'error' }).pipe(
    mapParseError({
      code: 'aggregate-replay-adapter-output-invalid',
      prefix: 'Invalid Aggregate replay adapter output',
    }),
  );
  if (
    (prepared._tag === 'AwaitingReceivingIdentity' &&
      (!needsReceivingIdentity || request.receivingIdentity !== undefined)) ||
    (prepared._tag === 'Prepared' &&
      needsReceivingIdentity &&
      request.receivingIdentity === undefined)
  ) {
    return yield* makeZerospinError('aggregate-replay-adapter-output-invalid');
  }
  return prepared;
});
