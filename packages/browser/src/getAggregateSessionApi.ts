import type { IAggregateSessionLock } from '@zerospin/core/aggregateSession/AggregateSessionLockSchema';
import type { IAggregateSessionOpenProof } from '@zerospin/core/aggregateSession/sessionIdentityBindings';
import type { IAggregateAuthenticationRequest } from '@zerospin/core/identity/types';
import { getApi } from '@zerospin/core/utils/getApi/getApi';
import type { GatewayApi } from '@zerospin/system-worker/GatewayApi/GatewayApi';

/** Start every HTTP batch with fresh authentication for the same selected Actor. */
export function getAggregateSessionApi(props: {
  apiUrl: string;
  publishableKey: string;
  systemName: string;
  aggregateName: string;
  aggregateVersion: number;
  sessionName: string;
  aggregateSessionLock: IAggregateSessionLock;
  authentication: IAggregateAuthenticationRequest;
  expectedUserId?: string | undefined;
  boundClaims?: Readonly<Record<string, unknown>> | undefined;
  openProof?: IAggregateSessionOpenProof | undefined;
}) {
  const {
    apiUrl,
    publishableKey,
    systemName,
    aggregateName,
    aggregateVersion,
    sessionName,
    aggregateSessionLock,
    authentication,
    expectedUserId,
    boundClaims,
    openProof,
  } = props;
  const { origin } = aggregateSessionLock;
  if (origin.kind !== 'actor') {
    throw new Error('Application API requires an actor session lock');
  }
  return getApi<GatewayApi>(apiUrl)(gateway => {
    const access = gateway
      .aggregate({
        publishableKey,
        systemName,
        name: aggregateName,
        version: aggregateVersion,
        actorName: origin.actorName,
        actorVersion: origin.actorVersion,
      })
      .authenticate(authentication);
    if (openProof !== undefined) {
      if (boundClaims === undefined || expectedUserId !== undefined) {
        throw new Error('Renewal requires the bound identity Session claims');
      }
      return access.renewSession({
        sessionName,
        aggregateSessionLock,
        expectedClaims: boundClaims,
        openProof,
      });
    }
    return access.openSession({
      sessionName,
      aggregateSessionLock,
      ...(expectedUserId === undefined ? {} : { expectedUserId }),
      ...(boundClaims === undefined ? {} : { expectedClaims: boundClaims }),
    });
  });
}
