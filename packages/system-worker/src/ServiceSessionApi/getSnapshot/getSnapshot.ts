import { ServiceSessionSnapshotSchema } from '@zerospin/core/serviceSession/ServiceSessionWireSchema';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { readDevelopmentHistory } from '../../developmentHistory.js';
import { rpcMethod, rpcRequestSchema } from '../../makeRpcApi/makeRpcApi.js';
import { ServiceActorVersionRepos } from '../../repoServices/ServiceActorVersionRepos.js';
import { verifyServiceNode } from '../../ServiceChain/verifyServiceNode.js';
import { getServiceVersionRepo } from '../../ServiceVersionRepo/getServiceVersionRepo.js';
import { requireServiceAccess } from '../../ServiceVersionRepo/requireServiceAccess.js';
import { sessionFailure } from '../../sessionFailure.js';
import { serviceSessionIdentity } from '../../sessionIdentity.js';
import {
  readAuthoredWorkerConfig,
  readExecutingSystemSpec,
} from '../../workerConfiguration/workerConfiguration.js';
import { Initialized } from '../Initialized.js';
/** Acquire the admitted selected owner and decode its single coherent snapshot at the wire boundary. */
export const getSnapshot = rpcMethod({
  name: 'ServiceSessionApi.getSnapshot',
  schema: rpcRequestSchema(
    Schema.toType(
      Schema.mutable(
        Schema.Tuple([
          Schema.Struct({ nodeId: Schema.NullOr(Schema.NonEmptyString) }),
        ]),
      ),
    ),
  ),
  parseError: {
    code: 'service-session-api-arguments-invalid',
    prefix: 'ServiceSessionApi.getSnapshot received invalid arguments',
  },
  linked: true,
})(
  function* (args) {
    const [{ nodeId }] = args;
    const session = yield* Initialized;
    const check = requireServiceAccess({
      ...session,
      ...session.serviceSessionLock,
    });
    yield* check;
    if (nodeId !== null) {
      yield* verifyServiceNode({
        ...session,
        ...session.serviceSessionLock,
        nodeId,
      }).pipe(
        Effect.mapError(error =>
          error.code === 'node-admission-identity-mismatch'
            ? makeZerospinError('node-recovery-caller-mismatch')
            : error,
        ),
      );
    }
    const owner = {
      systemId: session.systemId,
      serviceName: session.serviceName,
      serviceVersion: session.serviceVersion,
    };
    const actor = {
      actorName: session.serviceSessionLock.actorName,
      actorVersion: session.serviceSessionLock.actorVersion,
      identity: session.claims.identity,
    };
    const request = {
      claims: session.claims,
      sessionName: session.sessionName,
      serviceSessionLock: session.serviceSessionLock,
    };
    // Owner-only snapshots do not need an Actor projection.
    const snapshot = yield* Effect.gen(function* () {
      const authored = readAuthoredWorkerConfig();
      const hooked = authored
        ? authored.system.services[owner.serviceName]?.releases[
            owner.serviceVersion
          ]?.actors[actor.actorName]?.onEvaluatedCommand
        : readExecutingSystemSpec().services[owner.serviceName]?.actorVersions[
            actor.actorName
          ]?.[actor.actorVersion]?.onEvaluatedCommand;
      if (nodeId === null && !hooked) {
        const repo = yield* getServiceVersionRepo({ key: owner });
        return yield* Effect.promise(() =>
          repo.readStatelessActorSnapshot(actor, request),
        ).pipe(Effect.flatMap(readRpcEnvelope));
      }
      const repo = yield* (yield* ServiceActorVersionRepos).getRepo({
        key: { ...owner, ...actor },
      });
      return yield* Effect.promise(() =>
        repo.getSnapshot({
          ...request,
          nodeId,
          ...(session.initializedThrough === undefined
            ? {}
            : { initializedThrough: session.initializedThrough }),
        }),
      ).pipe(Effect.flatMap(readRpcEnvelope));
    });
    if (snapshot.serviceIndex < (session.initializedThrough ?? 0)) {
      return yield* makeZerospinError('actor-initializing');
    }
    yield* check;
    const developmentHistory = readDevelopmentHistory(session.systemId);
    return yield* Schema.decodeUnknownEffect(
      Schema.toType(ServiceSessionSnapshotSchema),
    )({
      ...snapshot,
      claims: serviceSessionIdentity(
        session.claims,
        session.serviceSessionLock.identityBindings,
      ),
      environment: env.ZEROSPIN_ENVIRONMENT,
      ...(developmentHistory === undefined ? {} : { developmentHistory }),
    }).pipe(
      mapParseError({
        code: 'service-session-snapshot-rpc-invalid',
        prefix: 'Invalid selected service snapshot',
      }),
    );
  },
  {
    onSuccess: success => ({ _tag: 'Success' as const, success }),
    onFailure: sessionFailure,
  },
);
