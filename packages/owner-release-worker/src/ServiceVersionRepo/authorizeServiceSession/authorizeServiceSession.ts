import {
  authorizeActor,
  requireUnexpired,
} from '@zerospin/core/actor/authorizeActor';
import { resolveInitializationCommand } from '@zerospin/core/actor/resolveInitializationCommand';
import { ActorFactsSchema } from '@zerospin/core/contracts/CommandSchema';
import { encodePayload } from '@zerospin/core/contracts/encodePayload';
import { makeContractReadDb } from '@zerospin/core/contracts/make/makeContractReadDb';
import type { ICommand } from '@zerospin/core/contracts/types';
import { VersionSchema } from '@zerospin/core/declaration/VersionSchema';
import type { IDb } from '@zerospin/core/drizzle/types';
import { provideReleaseLayer } from '@zerospin/core/execution/provideReleaseLayer';
import { runAuthoredCallback } from '@zerospin/core/execution/runAuthoredCallback';
import type { IAnyServiceRelease } from '@zerospin/core/service/types';
import type { IAnyServiceActorRelease } from '@zerospin/core/serviceActor/types';
import type { IServiceSessionLock } from '@zerospin/core/serviceSession/ServiceSessionLockSchema';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import { readAggregateApi } from '@zerospin/system-worker/AggregateVersionRepo/readAggregateApi';
import { executeDirectServiceCommand } from '@zerospin/system-worker/executeDirectServiceCommand/executeDirectServiceCommand';
import { validateServiceSessionLock } from '@zerospin/system-worker/ServiceAccessApi/authorize/authorizeServiceSession/validateServiceSessionLock/validateServiceSessionLock';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import type * as Semaphore from 'effect/Semaphore';

import { catchupMaterialization } from '../catchupMaterialization/catchupMaterialization.js';

type IMaterialization = Parameters<typeof catchupMaterialization>[0];

export const checkServiceAccess = Effect.fn(
  'ServiceVersionRepo.checkServiceAccess',
)(function* (props: {
  release: IAnyServiceRelease;
  db: IDb;
  materialization: IMaterialization;
  subject: unknown;
}) {
  const { release, db, materialization, subject } = props;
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
  yield* authorizeServiceActor({ actor, release, db, claims, materialization });
});

const authorizeServiceActor = Effect.fn(
  'ServiceVersionRepo.authorizeServiceActor',
)(function* (props: {
  materialization: IMaterialization;
  execution?: Semaphore.Semaphore;
  release: IAnyServiceRelease;
  actor: IAnyServiceActorRelease;
  db: IDb;
  claims: Readonly<Record<string, unknown>>;
}) {
  const { release, actor, db, claims, materialization, execution } = props;
  if (!actor.claimsSchema || !actor.authentication) {
    return yield* makeZerospinError('admission-policy-invalid');
  }
  const facts = yield* Schema.decodeUnknownEffect(actor.claimsSchema)(claims, {
    onExcessProperty: 'error',
  }).pipe(
    mapParseError({
      code: 'authorization-claims-invalid',
      prefix: 'Invalid Actor claims',
    }),
  );
  yield* requireUnexpired(facts);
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
  return facts;
});

/** Only a fresh open can initialize. Its System command reenters this Repo, so it must run outside the execution permit. */
export const authorizeServiceSession = Effect.fn(
  'ServiceVersionRepo.authorizeServiceSession',
)(function* (props: {
  materialization: IMaterialization;
  execution: Semaphore.Semaphore;
  systemId: string;
  serviceName: string;
  serviceVersion: number;
  serviceSessionLock: IServiceSessionLock;
  sessionName: string;
  claims: Readonly<Record<string, unknown>>;
  db: IDb;
}) {
  const {
    systemId,
    serviceName,
    serviceVersion,
    db,
    claims,
    execution,
    materialization,
  } = props;
  const {
    actor,
    serviceRelease: release,
    serviceSessionLock,
  } = yield* validateServiceSessionLock(props);
  const facts = yield* authorizeServiceActor({
    actor,
    release,
    db,
    claims,
    execution,
    materialization,
  });
  const initialize = actor.session?.initialize;
  if (!initialize) return serviceSessionLock;
  const executeCommand = Effect.fn(
    'ServiceVersionRepo.initialize.executeCommand',
  )(function* (requested: Omit<ICommand, 'id'>) {
    const { command, contract } = yield* resolveInitializationCommand({
      release,
      requested,
    });
    const payload = yield* encodePayload(contract, {
      version: command.contractVersion,
      payload: command.payload,
    });
    return yield* executeDirectServiceCommand({
      systemId,
      command: { ...command, serviceName, serviceVersion, payload },
    });
  });
  yield* runAuthoredCallback({
    code: 'service-initialization-failed',
    program: provideReleaseLayer(
      release,
      Effect.suspend(() =>
        initialize({
          identity: facts.identity,
          claims: facts.claims,
          db: makeContractReadDb({ db, models: actor.db.models }),
          executeCommand,
        }),
      ),
    ),
  });
  return serviceSessionLock;
}, Effect.scoped);
