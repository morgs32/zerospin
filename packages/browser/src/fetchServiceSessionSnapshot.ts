import type { ISessionOpenProof } from '@zerospin/core/identity/SessionOpenProofSchema';
import type { IServiceSessionLock } from '@zerospin/core/serviceSession/ServiceSessionLockSchema';
import { ServiceSessionSnapshotSchema } from '@zerospin/core/serviceSession/ServiceSessionWireSchema';
import type { IServiceSessionSnapshot } from '@zerospin/core/serviceSession/types';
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

import type { ICredentialsAdmission } from './browserSession/types.ts';
import { getServiceSessionApi } from './getServiceSessionApi.ts';

export const fetchServiceSessionSnapshot = makeFn(
  'fetchServiceSessionSnapshot',
)(function* (props: {
  apiUrl: string;
  publishableKey: string;
  systemName: string;
  getAdmission(): Promise<
    IResult<ICredentialsAdmission, IAnyError | IZerospinErrorJson>
  >;
  serviceName: string;
  serviceVersion: number;
  sessionName: string;
  serviceSessionLock: IServiceSessionLock;
  nodeId: string | null;
  boundClaims?: Readonly<Record<string, unknown>> | undefined;
  openProof?: ISessionOpenProof | undefined;
}): Effect.fn.Return<
  IServiceSessionSnapshot,
  IAnyError | IZerospinErrorJson,
  TelemetryCollector
> {
  const { getAdmission, nodeId, ...session } = props;
  const request = yield* Effect.promise(getAdmission).pipe(
    Effect.flatMap(envelope => decodeRpcOutcome(envelope)),
  );
  const sessionApi = yield* getServiceSessionApi({
    ...session,
    admission: request,
  });
  const snapshot = yield* sessionApi.getSnapshot({ nodeId });
  return yield* Schema.decodeUnknownEffect(
    Schema.toType(ServiceSessionSnapshotSchema),
  )(snapshot).pipe(
    mapParseError({
      code: 'service-session-snapshot-rpc-invalid',
      prefix: 'Invalid authenticated service session snapshot',
    }),
  );
});
