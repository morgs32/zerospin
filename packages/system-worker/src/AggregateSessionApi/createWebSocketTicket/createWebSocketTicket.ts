import { isIdentitySession } from '@zerospin/core/identity/sameSessionIdentity';
import { coreAbbreviations } from '@zerospin/core/utils/coreAbbreviations';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { mapParseError } from '@zerospin/error';
import { makeAbbreviationIdSchema } from '@zerospin/shapes';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { requireSessionAccess } from '../../AggregateChain/requireSessionAccess.js';
import { readDevelopmentHistory } from '../../developmentHistory.js';
import { rpcMethod, rpcRequestSchema } from '../../makeRpcApi/makeRpcApi.js';
import { SystemRepos } from '../../repoServices/SystemRepos.js';
import {
  aggregateSessionIdentity,
  identifyDeniedSession,
} from '../../sessionIdentity.js';
import { signSessionOpen } from '../../sessionOpenProof.js';
import { Initialized } from '../Initialized.js';

/** Decode the request before executing the authorized session operation. */
export const createWebSocketTicket = rpcMethod({
  name: 'AggregateSessionApi.createWebSocketTicket',
  schema: rpcRequestSchema(Schema.declare<[]>((_input): _input is [] => true)),
  parseError: {
    code: 'aggregate-session-api-arguments-invalid',
    prefix:
      'AggregateSessionApi.createWebSocketTicket received invalid arguments',
  },
  linked: true,
})(
  function* (_args) {
    const authResults = yield* Initialized;
    yield* requireSessionAccess(authResults).pipe(
      Effect.mapError(identifyDeniedSession(authResults.claims)),
    );
    return yield* Effect.gen(function* () {
      const {
        aggregateSessionLock,
        aggregateId,
        aggregateName,
        aggregateVersion,
        claims,
        systemId: configuredSystemId,
      } = authResults;
      // decode configuredSystemId as the system abbreviation ID
      const systemId = yield* Schema.decodeUnknownEffect(
        makeAbbreviationIdSchema(coreAbbreviations.system),
      )(configuredSystemId).pipe(
        mapParseError({
          code: 'aggregate-session-websocket-ticket-system-id-invalid',
          prefix: 'Failed to decode aggregate definition ticket systemId',
        }),
      );

      const systemRepo = yield* (yield* SystemRepos).getRepo({
        key: { systemId },
      });
      // retain the full declaration lock and exact Actor Chain admission
      const ticket = yield* Effect.promise(() =>
        systemRepo.createSessionWebSocketTicket({
          admission: {
            kind: 'aggregateActor',
            aggregateVersion,
            aggregateId,
            aggregateName,
            claims,
            nodeId: null,
            aggregateSessionLock,
          },
        }),
      ).pipe(Effect.flatMap(envelope => readRpcEnvelope(envelope)));

      // supply the ticket for the subsequent WebSocket upgrade
      const developmentHistory = readDevelopmentHistory(systemId);
      return {
        ticket,
        ...(isIdentitySession(claims)
          ? {
              openProof: yield* Effect.promise(() =>
                signSessionOpen(authResults),
              ),
            }
          : {}),
        claims: aggregateSessionIdentity(claims),
        aggregateId,
        environment: env.ZEROSPIN_ENVIRONMENT,
        ...(developmentHistory === undefined ? {} : { developmentHistory }),
      };
    });
  },
  {
    onSuccess: success => ({ _tag: 'Success' as const, success }),
    onFailure: failure => ({ _tag: 'Failure' as const, failure }),
  },
);
