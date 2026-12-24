import { AggregateSessionSnapshotSchema } from '@zerospin/core/aggregateSession/AggregateActorCommandSchema/AggregateActorCommandSchema';
import type { IAggregateSessionLock } from '@zerospin/core/aggregateSession/AggregateSessionLockSchema';
import type { IAggregateSessionOpenProof } from '@zerospin/core/aggregateSession/sessionIdentityBindings';
import type { IAggregateSessionSnapshot } from '@zerospin/core/aggregateSession/types';
import type { IAggregateAuthenticationRequest } from '@zerospin/core/identity/types';
import { decodeRpcOutcome } from '@zerospin/core/utils/decodeRpcOutcome';
import {
  mapParseError,
  type IAnyError,
  type IResult,
  type IZerospinErrorJson,
} from '@zerospin/error';
import { makeFn, type TelemetryCollector } from '@zerospin/logger';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { getAggregateSessionApi } from './getAggregateSessionApi.ts';

export const fetchAggregateSessionSnapshot = makeFn(
  'fetchAggregateSessionSnapshot',
)(function* (props: {
  apiUrl: string;
  publishableKey: string;
  systemName: string;
  getAuthenticationRequest(): Promise<
    IResult<IAggregateAuthenticationRequest, IAnyError | IZerospinErrorJson>
  >;
  aggregateName: string;
  aggregateVersion: number;
  sessionName: string;
  nodeId: string;
  openProof?: IAggregateSessionOpenProof | undefined;
  expectedClaims?: Readonly<Record<string, unknown>> | undefined;
  aggregateSessionLock: IAggregateSessionLock;
}): Effect.fn.Return<
  IAggregateSessionSnapshot,
  IAnyError | IZerospinErrorJson,
  TelemetryCollector
> {
  const { getAuthenticationRequest, nodeId, expectedClaims, ...selection } =
    props;
  const authentication = yield* Effect.promise(getAuthenticationRequest).pipe(
    Effect.flatMap(envelope => decodeRpcOutcome(envelope)),
  );
  const sessionApi = yield* getAggregateSessionApi({
    ...selection,
    authentication,
    boundClaims: expectedClaims,
  });
  const snapshot = yield* sessionApi.getSnapshot({
    nodeId,
  });
  return yield* Schema.decodeUnknownEffect(
    Schema.toType(AggregateSessionSnapshotSchema),
  )(snapshot).pipe(
    mapParseError({
      code: 'aggregate-session-snapshot-rpc-invalid',
      prefix: 'Invalid authenticated aggregate session snapshot',
    }),
  );
});
