import { actorOwnerModels } from '@zerospin/core/actor/actorOwnerModels';
import {
  authorizeActor,
  requireUnexpired,
} from '@zerospin/core/actor/authorizeActor';
import { encodeInitializationFacts } from '@zerospin/core/actor/resolveInitializationCommand';
import { ActorFactsSchema } from '@zerospin/core/contracts/CommandSchema';
import { encodePayload } from '@zerospin/core/contracts/encodePayload';
import { makeContractReadDb } from '@zerospin/core/contracts/make/makeContractReadDb';
import { VersionSchema } from '@zerospin/core/declaration/VersionSchema';
import type { IDb } from '@zerospin/core/drizzle/types';
import { provideReleaseLayer } from '@zerospin/core/execution/provideReleaseLayer';
import { runAuthoredCallback } from '@zerospin/core/execution/runAuthoredCallback';
import { resolveModels } from '@zerospin/core/models/selectionModels';
import type { IAnyServiceRelease } from '@zerospin/core/service/types';
import type { IAnyServiceActorRelease } from '@zerospin/core/serviceActor/types';
import { ServiceSessionLockSchema } from '@zerospin/core/serviceSession/ServiceSessionLockSchema';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import { readAggregateApi } from '@zerospin/system-worker/AggregateVersionRepo/readAggregateApi';
import { ServiceChains } from '@zerospin/system-worker/repoServices/ServiceChains';
import { validateServiceSessionLock } from '@zerospin/system-worker/ServiceAccessApi/authorize/authorizeServiceSession/validateServiceSessionLock/validateServiceSessionLock';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import type * as Semaphore from 'effect/Semaphore';

import { catchupMaterialization } from '../catchupMaterialization/catchupMaterialization.js';

type IMaterialization = Parameters<typeof catchupMaterialization>[0];

export const decodeServiceAccess = Effect.fn(
  'ServiceVersionRepo.decodeServiceAccess',
)(function* (props: { release: IAnyServiceRelease; subject: unknown }) {
  const { release, subject } = props;
  const { actorName, actorVersion, origin, claims } =
    yield* Schema.decodeUnknownEffect(
      Schema.Struct({
        actorName: Schema.NonEmptyString,
        actorVersion: VersionSchema,
        origin: Schema.Literals(['direct', 'session']),
        claims: ActorFactsSchema,
      }),
    )(subject, { onExcessProperty: 'error' }).pipe(
      mapParseError({
        code: 'session-access-subject-invalid',
        prefix: 'Invalid Service Actor access subject',
      }),
    );
  const actor = release.actors[actorName];
  if (
    !actor ||
    actor.version !== actorVersion ||
    (origin === 'session' && !actor.session)
  ) {
    return yield* makeZerospinError('actor-version-unsupported');
  }
  return yield* decodeServiceActor({ actor, release, claims });
});

export const decodeServiceSession = Effect.fn(
  'ServiceVersionRepo.decodeServiceSession',
)(function* (props: {
  serviceName: string;
  serviceVersion: number;
  request: unknown;
}) {
  const { serviceName, serviceVersion, request } = props;
  const input = yield* Schema.decodeUnknownEffect(
    Schema.Struct({
      sessionName: Schema.String,
      serviceSessionLock: Schema.Unknown,
      claims: Schema.Unknown,
    }),
  )(request, { onExcessProperty: 'error' }).pipe(
    mapParseError({
      code: 'service-authorization-arguments-invalid',
      prefix: 'Invalid Service authorization arguments',
    }),
  );
  const lock = yield* Schema.decodeUnknownEffect(ServiceSessionLockSchema)(
    input.serviceSessionLock,
    { onExcessProperty: 'error' },
  ).pipe(
    mapParseError({
      code: 'service-session-lock-invalid',
      prefix: 'Invalid Service Session lock',
    }),
  );
  const {
    actor,
    serviceRelease: release,
    serviceSessionLock,
  } = yield* validateServiceSessionLock({
    serviceName,
    serviceVersion,
    sessionName: input.sessionName,
    serviceSessionLock: lock,
  });
  const subject = yield* decodeServiceActor({
    actor,
    release,
    claims: input.claims,
  });
  return { subject, serviceSessionLock };
});

const decodeServiceActor = Effect.fn('ServiceVersionRepo.decodeServiceActor')(
  function* (props: {
    release: IAnyServiceRelease;
    actor: IAnyServiceActorRelease;
    claims: unknown;
  }) {
    const { release, actor, claims } = props;
    if (!actor.claimsSchema || !actor.authentication) {
      return yield* makeZerospinError('admission-policy-invalid');
    }
    const facts = yield* Schema.decodeUnknownEffect(actor.claimsSchema)(
      claims,
      {
        onExcessProperty: 'error',
      },
    ).pipe(
      mapParseError({
        code: 'authorization-claims-invalid',
        prefix: 'Invalid Actor claims',
      }),
    );
    yield* requireUnexpired(facts);
    return { release, actor, facts };
  },
);

export const checkServiceAccess = Effect.fn(
  'ServiceVersionRepo.checkServiceAccess',
)(function* (props: {
  materialization: IMaterialization;
  execution?: Semaphore.Semaphore;
  subject: Effect.Success<ReturnType<typeof decodeServiceActor>>;
  db: IDb;
}) {
  const { db, subject, materialization, execution } = props;
  const { release, actor, facts } = subject;
  yield* catchupMaterialization(materialization).pipe(
    Effect.catchCause(() =>
      Effect.fail(makeZerospinError('session-access-unavailable')),
    ),
  );
  const policy = requireUnexpired(facts).pipe(
    Effect.andThen(
      authorizeActor({
        release,
        actor,
        db,
        facts,
        readAggregateApi: readAggregateApi({
          serviceName: release.name,
          serviceVersion: release.version,
          actorName: actor.name,
        }),
      }),
    ),
  );
  const decision = yield* execution
    ? policy.pipe(execution.withPermits(1))
    : policy;
  if (decision._tag === 'ActorAccessDenied') {
    return yield* makeZerospinError('session-access-revoked');
  }
  yield* requireUnexpired(facts);
});

/** Check Session access and run its declared initializer on a fresh open. */
export const authorizeServiceSession = Effect.fn(
  'ServiceVersionRepo.authorizeServiceSession',
)(function* (props: {
  materialization: IMaterialization;
  execution: Semaphore.Semaphore;
  systemId: string;
  session: Effect.Success<ReturnType<typeof decodeServiceSession>>;
  db: IDb;
}) {
  const { systemId, session, db, execution, materialization } = props;
  const { subject, serviceSessionLock } = session;
  const { actor, release, facts } = subject;
  const { name: serviceName, version: serviceVersion } = release;
  yield* checkServiceAccess({ subject, db, execution, materialization });
  const initialize = actor.session?.initialize;
  if (!initialize) return { serviceSessionLock };
  const payload = yield* runAuthoredCallback({
    code: 'service-initialization-failed',
    program: provideReleaseLayer(
      release,
      Effect.suspend(() =>
        initialize.payload({
          identity: facts.identity,
          claims: facts.claims,
          db: makeContractReadDb({
            db,
            models: actorOwnerModels(actor),
            aggregateModels: resolveModels(release).aggregateModels,
            queryDb: actor.db,
          }),
        }),
      ),
    ),
  });
  yield* requireUnexpired(facts);
  if (payload === undefined) return { serviceSessionLock };
  const encodedClaims = yield* encodeInitializationFacts({
    actor,
    facts: facts,
  });
  const contract = initialize.command;
  const encodedPayload = yield* encodePayload(contract, {
    version: contract.version,
    payload,
  });
  // Chain execution reenters this Repo. The access permit has already been released.
  const chain = yield* (yield* ServiceChains).getRepo({
    key: { systemId, serviceName },
  });
  const admitted = yield* Effect.promise(() =>
    chain.admitInitializationCommand({
      serviceName,
      serviceVersion,
      origin: 'initialization',
      actorName: actor.name,
      actorVersion: actor.version,
      claims: encodedClaims,
      commandName: contract.commandName,
      contractVersion: contract.version,
      payload: encodedPayload,
    }),
  ).pipe(Effect.flatMap(readRpcEnvelope));
  const evaluated = yield* Effect.promise(() =>
    chain.executeCommand({ serviceIndex: admitted.serviceIndex }),
  ).pipe(Effect.flatMap(readRpcEnvelope));
  if (
    evaluated.origin !== 'initialization' ||
    evaluated.id !== admitted.id ||
    evaluated.serviceIndex !== admitted.serviceIndex ||
    evaluated.serviceVersion !== serviceVersion
  ) {
    return yield* makeZerospinError('service-command-identity-mismatch');
  }
  if (evaluated.outcome._tag === 'Failure') {
    return yield* makeZerospinError('service-initialization-failed');
  }
  return { serviceSessionLock, initializedThrough: evaluated.serviceIndex };
}, Effect.scoped);
