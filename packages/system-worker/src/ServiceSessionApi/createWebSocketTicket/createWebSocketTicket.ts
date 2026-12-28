import { VersionSchema } from '@zerospin/core/declaration/VersionSchema';
import { coreAbbreviations } from '@zerospin/core/utils/coreAbbreviations';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import { makeAbbreviationIdSchema } from '@zerospin/shapes';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { readDevelopmentHistory } from '../../developmentHistory.js';
import { rpcMethod, rpcRequestSchema } from '../../makeRpcApi/makeRpcApi.js';
import { SystemRepos } from '../../repoServices/SystemRepos.js';
import { requireServiceAccess } from '../../ServiceVersionRepo/requireServiceAccess.js';
import { sessionFailure } from '../../sessionFailure.js';
import {
  identifyDeniedSession,
  serviceSessionIdentity,
} from '../../sessionIdentity.js';
import { signSessionOpen } from '../../sessionOpenProof.js';
import { Initialized } from '../Initialized.js';

/** Decode the request before executing the authorized session operation. */
export const createWebSocketTicket = rpcMethod({
  name: 'ServiceSessionApi.createWebSocketTicket',
  schema: rpcRequestSchema(
    Schema.toType(
      Schema.mutable(
        Schema.Tuple([Schema.Struct({ serviceVersion: VersionSchema })]),
      ),
    ),
  ),
  parseError: {
    code: 'service-session-api-arguments-invalid',
    prefix:
      'ServiceSessionApi.createWebSocketTicket received invalid arguments',
  },
  linked: true,
})(
  function* (args) {
    const [{ serviceVersion }] = args;
    const authResults = yield* Initialized;
    if (serviceVersion !== authResults.serviceVersion) {
      return yield* makeZerospinError({
        code: 'service-version-unavailable',
        message:
          'The requested version is not available through this capability',
      });
    }
    return yield* Effect.gen(function* () {
      const {
        serviceSessionLock,
        serviceName,
        claims,

        systemId: configuredSystemId,
      } = authResults;

      // decode configuredSystemId as the system abbreviation ID
      const systemId = yield* Schema.decodeUnknownEffect(
        makeAbbreviationIdSchema(coreAbbreviations.system),
      )(configuredSystemId).pipe(
        mapParseError({
          code: 'service-session-websocket-ticket-system-id-invalid',
          prefix: 'Failed to decode service definition ticket systemId',
        }),
      );

      const systemRepo = yield* (yield* SystemRepos).getRepo({
        key: { systemId },
      });
      // retain the full declaration lock and exact Actor Chain admission
      yield* requireServiceAccess({
        ...authResults,
        ...serviceSessionLock,
      }).pipe(Effect.mapError(identifyDeniedSession(claims)));
      const ticket = yield* Effect.promise(() =>
        systemRepo.createSessionWebSocketTicket({
          admission: {
            kind: 'serviceActor',
            projection: authResults.projection,
            nodeId: null,
            serviceName,
            serviceVersion,
            claims,
            serviceSessionLock,
          },
        }),
      ).pipe(Effect.flatMap(envelope => readRpcEnvelope(envelope)));

      // supply the ticket for the subsequent WebSocket upgrade
      const developmentHistory = readDevelopmentHistory(systemId);
      return {
        ticket,
        openProof: yield* Effect.promise(() => signSessionOpen(authResults)),
        claims: serviceSessionIdentity(
          claims,
          serviceSessionLock.identityBindings,
        ),
        environment: env.ZEROSPIN_ENVIRONMENT,
        ...(developmentHistory === undefined ? {} : { developmentHistory }),
      };
    });
  },
  {
    onSuccess: success => ({ _tag: 'Success' as const, success }),
    onFailure: sessionFailure,
  },
);
