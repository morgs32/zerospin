import type { ISessionOpenProof } from '@zerospin/core/identity/SessionOpenProofSchema';
import type { IServiceSessionLock } from '@zerospin/core/serviceSession/ServiceSessionLockSchema';
import { getApi } from '@zerospin/core/utils/getApi/getApi';
import type { GatewayApi } from '@zerospin/system-worker/GatewayApi/GatewayApi';

import type { ICredentialsAdmission } from './browserSession/types.ts';

/** Start each Service RPC batch with fresh authentication. The signed lock distinguishes renewal from a fresh open. */
export function getServiceSessionApi(props: {
  apiUrl: string;
  publishableKey: string;
  systemName: string;
  serviceName: string;
  serviceVersion: number;
  sessionName: string;
  openProof?: ISessionOpenProof | undefined;
  boundClaims?: Readonly<Record<string, unknown>> | undefined;
  serviceSessionLock: IServiceSessionLock;
  admission: ICredentialsAdmission;
}) {
  const {
    apiUrl,
    publishableKey,
    systemName,
    serviceName,
    serviceVersion,
    sessionName,
    boundClaims,
    openProof,
    serviceSessionLock,
    admission: request,
  } = props;
  return getApi<GatewayApi>(apiUrl)(gatewayApi =>
    gatewayApi
      .service({
        publishableKey,
        systemName,
        name: serviceName,
        version: serviceVersion,
      })
      .admit({
        credentials: request.credentials,
        actorName: serviceSessionLock.actorName,
        actorVersion: serviceSessionLock.actorVersion,
      })
      .authorize({
        sessionName,
        serviceSessionLock,
        ...(openProof && { openProof }),
        ...(boundClaims === undefined ? {} : { expectedClaims: boundClaims }),
      }),
  );
}
