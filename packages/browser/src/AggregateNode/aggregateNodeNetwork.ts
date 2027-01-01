import { SessionOpenProofSchema } from '@zerospin/core/identity/SessionOpenProofSchema';
import {
  isZerospinError,
  makeZerospinError,
  prettyUnknownFailure,
} from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { createAggregateSessionWebSocketTicketForAuthentication } from '../createAggregateSessionWebSocketTicket.ts';
import { getAggregateSessionApi } from '../getAggregateSessionApi.ts';
import { nodeNetworkProgram, runNodeNetwork } from '../Node/runNodeNetwork.ts';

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
    register: (
      nodeId: string,
      create: boolean,
      developmentHistoryId?: string,
    ) => {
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
