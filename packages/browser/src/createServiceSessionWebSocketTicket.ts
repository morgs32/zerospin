import { SessionOpenProofSchema } from '@zerospin/core/identity/SessionOpenProofSchema';
import type { IServiceSessionLock } from '@zerospin/core/serviceSession/ServiceSessionLockSchema';
import { decodeRpcOutcome } from '@zerospin/core/utils/decodeRpcOutcome';
import {
  makeZerospinError,
  type IAnyError,
  type IResult,
  type IZerospinErrorJson,
} from '@zerospin/error';
import { makeFn } from '@zerospin/logger';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import type { ICredentialsAdmission } from './browserSession/types.ts';
import { getServiceSessionApi } from './getServiceSessionApi.ts';

export const createServiceSessionWebSocketTicket = makeFn(
  'createServiceSessionWebSocketTicket',
)(function* <
  ADMISSION extends IResult<
    ICredentialsAdmission,
    IAnyError | IZerospinErrorJson
  >,
>(props: {
  apiUrl: string;
  publishableKey: string;
  systemName: string;
  getAdmission(): Promise<ADMISSION>;
  serviceName: string;
  serviceVersion: number;
  sessionName: string;
  serviceSessionLock: IServiceSessionLock;
}) {
  const {
    apiUrl,
    sessionName,
    getAdmission,
    publishableKey,
    serviceSessionLock,
    serviceName,
    systemName,
    serviceVersion,
  } = props;
  const request = yield* Effect.promise(getAdmission).pipe(
    Effect.flatMap(envelope => decodeRpcOutcome(envelope)),
  );
  return yield* createServiceSessionWebSocketTicketForAdmission({
    apiUrl,
    publishableKey,
    systemName,
    serviceName,
    serviceVersion,
    sessionName,
    serviceSessionLock,
    admission: request,
  });
});

/** Select the actual session capability after its admission request is already available. */
export const createServiceSessionWebSocketTicketForAdmission = makeFn(
  'createServiceSessionWebSocketTicketForAdmission',
)(function* (props: Parameters<typeof getServiceSessionApi>[0]) {
  const { serviceVersion } = props;
  const sessionApi = yield* getServiceSessionApi(props);
  const ticket = yield* sessionApi.createWebSocketTicket({ serviceVersion });
  if (!Schema.is(SessionOpenProofSchema)(ticket.openProof)) {
    return yield* makeZerospinError('session-identity-binding-invalid');
  }
  return ticket;
});
