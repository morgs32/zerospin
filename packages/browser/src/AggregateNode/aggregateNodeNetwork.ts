import type { IHistoryRequest } from '@zerospin/core/commandHistory/CommandHistorySchema';
import { SessionOpenProofSchema } from '@zerospin/core/identity/SessionOpenProofSchema';
import {
  isZerospinError,
  makeZerospinError,
  prettyUnknownFailure,
} from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schedule from 'effect/Schedule';
import * as Schema from 'effect/Schema';

import { createAggregateSessionWebSocketTicketForAuthentication } from '../createAggregateSessionWebSocketTicket.ts';
import { fetchAggregateSessionSnapshot } from '../fetchAggregateSessionSnapshot.ts';
import { getAggregateSessionApi } from '../getAggregateSessionApi.ts';
import { nodeNetworkProgram, runNodeNetwork } from '../Node/runNodeNetwork.ts';
import { isLocalNodeEndpoint } from '../Node/selectDevelopmentStorage.ts';

import type { IAggregateNodeRequest } from './aggregateNodeRequest.ts';
import type { IAggregateNodeAdmission } from './verifiedAggregateAdmission.ts';

export const aggregateNodeNetwork = (
  request: IAggregateNodeRequest,
  credentials: IAggregateNodeAdmission,
  boundClaims?: Readonly<Record<string, unknown>>,
) => {
  const { admission: authentication, renewal } = credentials;
  const openProof = renewal?.openProof;
  const common = {
    ...request,
    aggregateSessionLock: request.lock,
    authentication,
    boundClaims,
    openProof,
  };
  return {
    getCommandHistory: (page: IHistoryRequest) =>
      runNodeNetwork(
        Effect.gen(function* () {
          const sessionApi = yield* getAggregateSessionApi(common);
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
          if (request.lock.origin.kind !== 'actor') {
            return yield* makeZerospinError(
              'node-authentication-identity-mismatch',
            );
          }
          const sessionApi = yield* getAggregateSessionApi(common);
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
    snapshot: async (nodeId: string) => {
      const snapshot = await runNodeNetwork(
        fetchAggregateSessionSnapshot({
          ...request,
          aggregateSessionLock: request.lock,
          getAuthenticationRequest: async () => ({
            _tag: 'Success' as const,
            success: authentication,
          }),
          nodeId,
          expectedClaims: boundClaims,
          openProof,
        }).pipe(
          // Wait for the Actor projection to reach its initial checkpoint.
          Effect.retry({
            times: 12,
            schedule: Schedule.spaced(250),
            while: error => error.code === 'actor-initializing',
          }),
        ),
        { endpoint: request.apiUrl, operation: 'getSnapshot' },
      );
      if (
        snapshot.aggregateName !== request.aggregateName ||
        snapshot.aggregateVersion !== request.aggregateVersion ||
        request.lock.origin.kind !== 'actor' ||
        snapshot.actorName !== request.lock.origin.actorName ||
        snapshot.actorVersion !== request.lock.origin.actorVersion ||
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
        createAggregateSessionWebSocketTicketForAuthentication(common).pipe(
          Effect.tap(ticket => {
            if (request.localAccountId === undefined) return Effect.void;
            if (!Schema.is(SessionOpenProofSchema)(ticket.openProof)) {
              return Effect.fail(
                makeZerospinError('session-identity-binding-invalid'),
              );
            }
            // A late response cannot replace a newer proof from this provider.
            if (renewal && renewal.openProof === openProof) {
              renewal.openProof = ticket.openProof;
            }
            return Effect.void;
          }),
        ),
        { endpoint: request.apiUrl, operation: 'createWebSocketTicket' },
      ),
  };
};
