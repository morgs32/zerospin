import type { IAnyAggregateRelease } from '@zerospin/core/aggregate/types';
import type { IAggregateSessionLock } from '@zerospin/core/aggregateSession/AggregateSessionLockSchema';
import { makeAggregateSessionLockKey } from '@zerospin/core/aggregateSession/make/makeAggregateSessionLockKey';
import { makeAggregateSessionSpec } from '@zerospin/core/aggregateSession/make/makeAggregateSessionSpec';
import { getByKeyOrThrow } from '@zerospin/core/utils/getByKeyOrThrow';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';

import { requireSupportedSessionLock } from '../../sessionLockValidation/requireSupportedSessionLock.js';

import { selectAggregateLockMembers } from './selectAggregateLockMembers.js';

/*
 * An Aggregate session lock selects declarations from the running Actor.
 * The Actor supplies its claims schema and governs which rows are visible.
 *
 * 1. Resolve the Actor named by the lock.
 * 2. Build the session from the selected declarations.
 * 3. Check the complete lock against the running definition.
 */
export const validateAggregateSessionLock = Effect.fn(
  'AggregateVersionRepo.validateAggregateSessionLock',
)(function* (props: {
  aggregateRelease: IAnyAggregateRelease;
  sessionName: string;
  aggregateSessionLock: IAggregateSessionLock;
}) {
  const { aggregateRelease, sessionName, aggregateSessionLock } = props;

  // 1 — Keep the lock key for diagnostics while checking the exact Actor version.
  const aggregateSessionLockKey =
    yield* makeAggregateSessionLockKey(aggregateSessionLock);
  if (aggregateSessionLock.origin.kind !== 'actor') {
    return yield* makeZerospinError('actor-session-origin-required');
  }
  const actor = yield* getByKeyOrThrow({
    record: aggregateRelease.actors,
    key: aggregateSessionLock.origin.actorName,
    recordKind: 'actor',
  });
  if (actor.version !== aggregateSessionLock.origin.actorVersion) {
    return yield* makeZerospinError('actor-version-unsupported');
  }

  if (!actor.session || !actor.authentication || !actor.claimsSchema) {
    return yield* makeZerospinError('aggregate-session-lock-unsupported');
  }
  // 2 — A subset must still cover the operations of every selected contract.
  const selection = yield* selectAggregateLockMembers({
    aggregateRelease,
    actor,
    lock: aggregateSessionLock,
    lockKey: aggregateSessionLockKey,
  });
  const sessionSpec = makeAggregateSessionSpec(
    {
      aggregateName: aggregateRelease.name,
      aggregateVersion: aggregateRelease.version,
      actorName: actor.name,
      actorVersion: actor.version,
      identity: actor.authentication?.identity,
      claimsSchema: actor.claimsSchema,
      sessionName,
      ...selection,
      modelNames: Object.keys(selection.models).toSorted(),
    },
    aggregateRelease.models,
  );

  // 3 — Use the rebuilt definition to identify a mismatched session or declaration.
  yield* requireSupportedSessionLock({
    expected: sessionSpec.aggregateSessionLock,
    submitted: aggregateSessionLock,
    refuse: definitionPath =>
      makeZerospinError({
        code: 'aggregate-session-lock-unsupported',
        message:
          'The requested aggregate definition lock does not match the running System definitions',
        extra: {
          aggregateSession: {
            aggregateName: aggregateRelease.name,
            sessionName,
          },
          aggregateSessionLockKey,
          definitionPath,
          reason:
            definitionPath === 'lock.sessionName'
              ? 'session-mismatch'
              : 'definition-mutated',
        },
      }),
  });
  return {
    actor,
    models: selection.models,
    sessionSpec: {
      ...sessionSpec,
      aggregateSessionLock: {
        ...sessionSpec.aggregateSessionLock,
        origin: aggregateSessionLock.origin,
      },
    },
  };
});
