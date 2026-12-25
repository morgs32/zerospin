import {
  authorizeActor,
  requireUnexpired,
} from '@zerospin/core/actor/authorizeActor';
import { resolveInitializationCommand } from '@zerospin/core/actor/resolveInitializationCommand';
import type { IAggregateSessionLock } from '@zerospin/core/aggregateSession/AggregateSessionLockSchema';
import type { ICommandOutcome } from '@zerospin/core/contracts/CommandOutcomeSchema';
import type { DirectSystemAggregateCommandSchema } from '@zerospin/core/contracts/CommandSchema';
import { encodePayload } from '@zerospin/core/contracts/encodePayload';
import { makeContractReadDb } from '@zerospin/core/contracts/make/makeContractReadDb';
import type { ICommand } from '@zerospin/core/contracts/types';
import type { IDb } from '@zerospin/core/drizzle/types';
import { provideReleaseLayer } from '@zerospin/core/execution/provideReleaseLayer';
import { runAuthoredCallback } from '@zerospin/core/execution/runAuthoredCallback';
import { System } from '@zerospin/core/system/System';
import { getByKeyOrThrow } from '@zerospin/core/utils/getByKeyOrThrow';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import { validateAggregateSessionLock } from '@zerospin/system-worker/AggregateVersionRepo/authorizeAggregateSession/validateAggregateSessionLock';
import { readAggregateApi } from '@zerospin/system-worker/AggregateVersionRepo/readAggregateApi';
import type { AggregateChains } from '@zerospin/system-worker/repoServices/AggregateChains';
import type { AggregateVersionRepos } from '@zerospin/system-worker/repoServices/AggregateVersionRepos';
import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { pick } from 'es-toolkit';

/*
 * Admit an application session against this aggregate instance and release.
 *
 * 1. Select the Repo-owned aggregate release and validate the session lock.
 * 2. Decode actor claims and check aggregate instance membership.
 * 3. Invoke the actor authorizer and return the checked session spec.
 */
export const authorizeAggregateSession = Effect.fn(
  'AggregateVersionRepo.authorizeAggregateSession',
)(function* (props: {
  systemId: string;
  aggregateId: string;
  aggregateName: string;
  aggregateVersion: number;
  sessionName: string;
  claims: Readonly<Record<string, unknown>>;
  aggregateSessionLock: IAggregateSessionLock;
  db: IDb;
  // Only actual admission backpressure from this framework callback escapes
  // authored-refusal normalization; an authored error code grants no exemption.
  executeSystemAggregateCommand(props: {
    systemId: string;
    command: typeof DirectSystemAggregateCommandSchema.Type;
  }): Effect.Effect<
    ICommandOutcome,
    unknown,
    AggregateChains | AggregateVersionRepos
  >;
}) {
  const {
    aggregateId,
    aggregateName,
    aggregateVersion,
    sessionName,
    aggregateSessionLock,
    db,
    claims: suppliedClaims,
    executeSystemAggregateCommand,
    systemId,
  } = props;

  const system = yield* System;

  // 1 — resolve the release and validate the exact actor and declaration lock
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

  // 2 — claims validation applies even to the default authorizer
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

  // 3 — Check the deadline on both sides of potentially remote reads.
  if (!actor.identityBindings) {
    return yield* makeZerospinError('admission-policy-invalid');
  }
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
  const checked = {
    ...sessionSpec,
    identityBindings: pick(
      actor.identityBindings,
      Object.keys(aggregateSessionLock.contracts),
    ),
  };
  const { initialize } = actor.session;
  if (!initialize) return checked;
  // Initialization can reenter the same Chain. Never hold an execution permit here.
  const admissionBackpressure = new Set<unknown>();
  const executeCommand = Effect.fn('authorization.executeCommand')(function* (
    requested: Omit<ICommand, 'id'>,
  ) {
    const { command, contract } = yield* resolveInitializationCommand({
      release: aggregateRelease,
      requested,
    });
    const payload = yield* encodePayload(contract, {
      version: command.contractVersion,
      payload: command.payload,
    });
    return yield* executeSystemAggregateCommand({
      systemId,
      command: {
        ...command,
        payload,
        aggregateId,
        aggregateName,
        aggregateVersion,
      },
    }).pipe(
      Effect.tapError(error =>
        Effect.sync(() => {
          if (
            typeof error === 'object' &&
            error !== null &&
            'code' in error &&
            error.code === 'aggregate-admission-backlog-full'
          ) {
            admissionBackpressure.add(error);
          }
        }),
      ),
    );
  });
  const access = {
    aggregateId,
    db: makeContractReadDb({ db, models: actor.db.models }),
    executeCommand,
  };
  yield* Effect.suspend(() =>
    initialize({
      ...access,
      identity: claims.identity,
      claims: claims.claims,
    }),
  ).pipe(
    program => provideReleaseLayer(aggregateRelease, program),
    Effect.catchCause(cause => {
      const reason = cause.reasons[0];
      if (
        cause.reasons.length === 1 &&
        reason !== undefined &&
        Cause.isFailReason(reason) &&
        admissionBackpressure.has(reason.error)
      ) {
        return Effect.failCause(cause);
      }
      return runAuthoredCallback({
        program: Effect.failCause(cause),
        code: 'aggregate-authorization-failed',
      });
    }),
  );
  return checked;
}, Effect.scoped);
