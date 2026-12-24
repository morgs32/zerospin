import type { IAggregateSessionLock } from '@zerospin/core/aggregateSession/AggregateSessionLockSchema';
import type { IAggregateAuthenticationRequest } from '@zerospin/core/identity/types';
import { decodeRpcOutcome } from '@zerospin/core/utils/decodeRpcOutcome';
import {
  type IAnyError,
  type IResult,
  type IZerospinErrorJson,
} from '@zerospin/error';
import { makeFn } from '@zerospin/logger';
import * as Effect from 'effect/Effect';

import { getAggregateSessionApi } from './getAggregateSessionApi.ts';

export const createAggregateSessionWebSocketTicket = makeFn(
  'createAggregateSessionWebSocketTicket',
)(function* <
  AUTHENTICATION extends IResult<
    IAggregateAuthenticationRequest,
    IAnyError | IZerospinErrorJson
  >,
>(props: {
  apiUrl: string;
  publishableKey: string;
  systemName: string;
  getAuthenticationRequest(): Promise<AUTHENTICATION>;
  aggregateName: string;
  aggregateVersion: number;
  sessionName: string;
  aggregateSessionLock: IAggregateSessionLock;
}) {
  const { getAuthenticationRequest, ...selection } = props;
  const authentication = yield* Effect.promise(getAuthenticationRequest).pipe(
    Effect.flatMap(envelope => decodeRpcOutcome(envelope)),
  );
  return yield* createAggregateSessionWebSocketTicketForAuthentication({
    ...selection,
    authentication,
  });
});

export const createAggregateSessionWebSocketTicketForAuthentication = makeFn(
  'createAggregateSessionWebSocketTicketForAuthentication',
)(function* (props: Parameters<typeof getAggregateSessionApi>[0]) {
  const sessionApi = yield* getAggregateSessionApi(props);
  return yield* sessionApi.createWebSocketTicket();
});
