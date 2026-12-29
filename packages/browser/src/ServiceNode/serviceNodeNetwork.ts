import type { IHistoryRequest } from '@zerospin/core/commandHistory/CommandHistorySchema';
import type { ISessionOpenProof } from '@zerospin/core/identity/SessionOpenProofSchema';
import {
  isZerospinError,
  makeZerospinError,
  prettyUnknownFailure,
} from '@zerospin/error';
import * as Effect from 'effect/Effect';

import type { ICredentialsAdmission } from '../browserSession/types.ts';
import { createServiceSessionWebSocketTicketForAdmission } from '../createServiceSessionWebSocketTicket.ts';
import { fetchServiceSessionSnapshot } from '../fetchServiceSessionSnapshot.ts';
import { getServiceSessionApi } from '../getServiceSessionApi.ts';
import { nodeNetworkProgram, runNodeNetwork } from '../Node/runNodeNetwork.ts';
import { isLocalNodeEndpoint } from '../Node/selectDevelopmentStorage.ts';

import type { IServiceNodeRequest } from './serviceNodeRequest.ts';
import type { IVerifiedServiceAdmission } from './verifiedServiceAdmission.ts';
export const serviceNodeNetwork = (
  request: IServiceNodeRequest,
  credentials:
    | IVerifiedServiceAdmission
    | {
        admission: ICredentialsAdmission;
        boundClaims?: Readonly<Record<string, unknown>> | undefined;
        openProof?: ISessionOpenProof | undefined;
      },
) => {
  const { admission, openProof } = credentials;
  const boundClaims =
    'identity' in credentials
      ? credentials.identity.claims
      : credentials.boundClaims;
  const common = {
    ...request,
    serviceSessionLock: request.lock,
    boundClaims,
    openProof,
  };
  return {
    getCommandHistory: (page: IHistoryRequest) =>
      runNodeNetwork(
        Effect.gen(function* () {
          const sessionApi = yield* getServiceSessionApi({
            ...common,
            admission,
          });
          return yield* sessionApi.getCommandHistory(page);
        }),
        { endpoint: request.apiUrl, operation: 'getCommandHistory' },
      ),
    register: (
      nodeId: string,
      create: boolean,
      developmentHistoryId?: string,
    ) => {
      if (!isLocalNodeEndpoint(request.apiUrl)) {
        return Promise.resolve('not-local' as const);
      }
      return runNodeNetwork(
        Effect.gen(function* () {
          const sessionApi = yield* getServiceSessionApi({
            ...common,
            admission,
          });
          return yield* sessionApi.registerNode({
            nodeId,
            create,
            ...(developmentHistoryId === undefined
              ? {}
              : { developmentHistoryId }),
          });
        }),
        { endpoint: request.apiUrl, operation: 'registerNode' },
      ).catch(error => {
        if (
          isZerospinError(error) &&
          error.code === 'node-development-history-mismatch'
        ) {
          throw makeZerospinError({
            code: 'node-development-registration-stale',
            cause: prettyUnknownFailure(error),
          });
        }
        throw error;
      });
    },
    snapshot: async (nodeId: string | null) => {
      const snapshot = await runNodeNetwork(
        fetchServiceSessionSnapshot({
          ...common,
          getAdmission: async () => ({
            _tag: 'Success' as const,
            success: admission,
          }),
          nodeId,
        }),
        { endpoint: request.apiUrl, operation: 'getSnapshot' },
      );
      if (
        snapshot.serviceName !== request.serviceName ||
        snapshot.serviceVersion !== request.serviceVersion ||
        snapshot.actorName !== request.lock.actorName ||
        snapshot.actorVersion !== request.lock.actorVersion ||
        snapshot.sessionName !== request.sessionName
      ) {
        throw makeZerospinError({
          code: 'node-authentication-identity-mismatch',
        });
      }
      return snapshot;
    },
    ticketProgram: () =>
      nodeNetworkProgram(
        createServiceSessionWebSocketTicketForAdmission({
          ...common,
          admission,
        }),
        { endpoint: request.apiUrl, operation: 'createWebSocketTicket' },
      ),
  };
};
