import {
  prepareFactFields,
  receivingActorFacts,
} from '@zerospin/core/actor/adaptActorFacts';
import type { IAnyAggregateRelease } from '@zerospin/core/aggregate/types';
import { AdapterRefused } from '@zerospin/core/contracts/AdapterRefused';
import { withCommandEvaluationClock } from '@zerospin/core/contracts/withCommandEvaluationClock';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import { isEqual } from 'es-toolkit';

import type { IAdmittedAggregateCommand } from '../AggregateChain/types.js';
import { findExecutionContract } from '../AggregateVersionRepo/utils/findExecutionContract.js';
import type { IPreparedAggregateReplayPayload } from '../AggregateVersionRepo/utils/resolveAggregateExecution.js';

export const prepareAggregateReplayInputForRelease = Effect.fn(
  'AggregateVersionRepo.prepareAggregateReplayInputForRelease',
)(function* <E, R>(props: {
  command: Exclude<IAdmittedAggregateCommand, { origin: 'subscription' }>;
  release: IAnyAggregateRelease;
  prepare: (
    receivingIdentity?: ReturnType<typeof prepareFactFields>,
  ) => Effect.Effect<IPreparedAggregateReplayPayload, E, R>;
}) {
  const { command, release, prepare } = props;
  const prepared = yield* prepare();
  if (prepared._tag !== 'AwaitingReceivingIdentity') {
    return { prepared, receivingFacts: undefined };
  }

  const actor =
    'actorName' in command ? release.actors[command.actorName] : undefined;
  const contract = findExecutionContract(release, command);
  if (
    !('actorName' in command) ||
    command.actorAccess?._tag !== 'Authorized' ||
    actor === undefined ||
    actor.version <= command.actorVersion ||
    contract === undefined ||
    contract.version >= command.contractVersion ||
    prepared.actorClaims.aggregateId !== command.aggregateId ||
    command.outcome === null
  ) {
    return yield* makeZerospinError(
      'aggregate-replay-prepared-payload-invalid',
    );
  }

  // Only the receiving release owns the forward Actor adapter. Send its
  // verified identity back to the source release for the contract downgrade.
  const facts = yield* Effect.result(
    withCommandEvaluationClock(
      receivingActorFacts({
        actor,
        fromVersion: command.actorVersion,
        original: prepared.actorClaims,
        originalAccess: command.actorAccess.access,
      }),
      command.outcome.finalizedAt,
    ),
  );
  if (facts._tag === 'Failure') {
    if (facts.failure !== AdapterRefused) {
      return yield* Effect.fail(facts.failure);
    }
    return {
      prepared: { _tag: 'Refused' } as const,
      receivingFacts: undefined,
    };
  }
  if (facts.success.identity === undefined) {
    return yield* makeZerospinError('actor-facts-adapter-missing');
  }

  const finished = yield* prepare(prepareFactFields(facts.success.identity));
  if (finished._tag === 'Refused') {
    return { prepared: finished, receivingFacts: undefined };
  }
  if (
    finished._tag !== 'Prepared' ||
    finished.downFacts !== null ||
    !isEqual(finished.actorClaims, prepared.actorClaims)
  ) {
    return yield* makeZerospinError(
      'aggregate-replay-prepared-payload-invalid',
    );
  }
  return { prepared: finished, receivingFacts: facts.success };
});
