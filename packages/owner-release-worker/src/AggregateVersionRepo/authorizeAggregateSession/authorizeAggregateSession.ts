import { actorOwnerModels } from '@zerospin/core/actor/actorOwnerModels';
import {
  authorizeActor,
  requireUnexpired,
} from '@zerospin/core/actor/authorizeActor';
import { encodeInitializationFacts } from '@zerospin/core/actor/resolveInitializationCommand';
import { AggregateSessionLockSchema } from '@zerospin/core/aggregateSession/AggregateSessionLockSchema';
import { encodePayload } from '@zerospin/core/contracts/encodePayload';
import { makeContractReadDb } from '@zerospin/core/contracts/make/makeContractReadDb';
import type { IDb } from '@zerospin/core/drizzle/types';
import { provideReleaseLayer } from '@zerospin/core/execution/provideReleaseLayer';
import { runAuthoredCallback } from '@zerospin/core/execution/runAuthoredCallback';
import { resolveModels } from '@zerospin/core/models/selectionModels';
import { System } from '@zerospin/core/system/System';
import { getByKeyOrThrow } from '@zerospin/core/utils/getByKeyOrThrow';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import { validateAggregateSessionLock } from '@zerospin/system-worker/AggregateVersionRepo/authorizeAggregateSession/validateAggregateSessionLock';
import { readAggregateApi } from '@zerospin/system-worker/AggregateVersionRepo/readAggregateApi';
import { AggregateChains } from '@zerospin/system-worker/repoServices/AggregateChains';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { pick } from 'es-toolkit';

export const decodeAggregateSession = Effect.fn(
  'AggregateVersionRepo.decodeAggregateSession',
)(function* (props: {
  aggregateId: string;
  aggregateName: string;
  aggregateVersion: number;
  request: unknown;
}) {
  const { aggregateId, aggregateName, aggregateVersion, request } = props;
  const input = yield* Schema.decodeUnknownEffect(
    Schema.Struct({
      sessionName: Schema.String,
      aggregateSessionLock: Schema.Unknown,
      claims: Schema.Unknown,
    }),
  )(request, { onExcessProperty: 'error' }).pipe(
    mapParseError({
      code: 'aggregate-authorization-arguments-invalid',
      prefix: 'Invalid Aggregate authorization arguments',
    }),
  );
  const aggregateSessionLock = yield* Schema.decodeUnknownEffect(
    AggregateSessionLockSchema,
  )(input.aggregateSessionLock, { onExcessProperty: 'error' }).pipe(
    mapParseError({
      code: 'aggregate-session-lock-invalid',
      prefix: 'Invalid Aggregate Session lock',
    }),
  );
  const { sessionName, claims: suppliedClaims } = input;
  const system = yield* System;

  const aggregateRegistry = yield* getByKeyOrThrow({
    record: system.aggregates,
    key: aggregateName,
    recordKind: 'aggregates',
  });
  const aggregateRelease = yield* getByKeyOrThrow({
    record: aggregateRegistry.releases,
    key: aggregateVersion,
    recordKind: 'listed versions',
  });
  const { actor, sessionSpec } = yield* validateAggregateSessionLock({
    aggregateRelease,
    sessionName,
    aggregateSessionLock,
  });

  if (!actor.claimsSchema || !actor.session) {
    return yield* makeZerospinError('admission-policy-invalid');
  }
  const claims = yield* Schema.decodeUnknownEffect(actor.claimsSchema)(
    suppliedClaims,
    { onExcessProperty: 'error' },
  ).pipe(
    mapParseError({
      code: 'authorization-claims-invalid',
      prefix: 'Invalid actor claims',
    }),
  );
  if (claims.aggregateId !== aggregateId) {
    return yield* makeZerospinError('actor-capability-mismatch');
  }

  if (!actor.identityBindings) {
    return yield* makeZerospinError('admission-policy-invalid');
  }
  yield* requireUnexpired(claims);
  const checked = {
    ...sessionSpec,
    identityBindings: pick(
      actor.identityBindings,
      Object.keys(aggregateSessionLock.contracts),
    ),
  };
  return { aggregateId, aggregateRelease, actor, claims, checked };
});

/** Check the deadline again after catchup and after potentially remote policy reads. */
export const authorizeAggregateSession = Effect.fn(
  'AggregateVersionRepo.authorizeAggregateSession',
)(function* (props: {
  session: Effect.Success<ReturnType<typeof decodeAggregateSession>>;
  systemId: string;
  db: IDb;
}) {
  const { session, systemId, db } = props;
  const { aggregateId, aggregateRelease, actor, claims, checked } = session;
  const { name: aggregateName, version: aggregateVersion } = aggregateRelease;
  yield* requireUnexpired(claims);
  const decision = yield* authorizeActor({
    release: aggregateRelease,
    actor,
    aggregateId,
    readAggregateApi: readAggregateApi({
      aggregateName,
      aggregateVersion,
      actorName: actor.name,
    }),
    db,
    facts: claims,
  });
  if (decision._tag === 'ActorAccessDenied') {
    return yield* makeZerospinError('session-access-revoked');
  }
  yield* requireUnexpired(claims);
  const initialize = actor.session?.initialize;
  if (!initialize) return checked;
  const payload = yield* runAuthoredCallback({
    code: 'aggregate-authorization-failed',
    program: provideReleaseLayer(
      aggregateRelease,
      Effect.suspend(() =>
        initialize.payload({
          aggregateId,
          identity: claims.identity,
          claims: claims.claims,
          db: makeContractReadDb({
            db,
            models: actorOwnerModels(actor),
            serviceModels: resolveModels(aggregateRelease).serviceModels,
          }),
        }),
      ),
    ),
  });
  yield* requireUnexpired(claims);
  if (payload === undefined) return checked;
  const encodedClaims = yield* encodeInitializationFacts({
    actor,
    facts: claims,
  });
  const contract = initialize.command;
  const encodedPayload = yield* encodePayload(contract, {
    version: contract.version,
    payload,
  });
  // Chain execution reenters this Repo. The access permit has already been released.
  const chain = yield* (yield* AggregateChains).getRepo({
    key: { systemId, aggregateId, aggregateName },
  });
  const admitted = yield* Effect.promise(() =>
    chain.admitInitializationCommand({
      aggregateId,
      aggregateName,
      aggregateVersion,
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
    chain.executeCommand({ aggregateIndex: admitted.aggregateIndex }),
  ).pipe(Effect.flatMap(readRpcEnvelope));
  if (
    evaluated.origin !== 'initialization' ||
    evaluated.id !== admitted.id ||
    evaluated.aggregateIndex !== admitted.aggregateIndex ||
    evaluated.aggregateVersion !== aggregateVersion
  ) {
    return yield* makeZerospinError('aggregate-command-identity-mismatch');
  }
  if (evaluated.outcome._tag === 'Failure') {
    return yield* makeZerospinError('aggregate-authorization-failed');
  }
  return { ...checked, initializedThrough: evaluated.aggregateIndex };
}, Effect.scoped);
