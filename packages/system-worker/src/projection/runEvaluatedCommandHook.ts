import {
  authorizeActorAtEvaluation,
  type IActorAuthorizationOwner,
} from '@zerospin/core/actor/authorizeActor';
import { applyDeferredOperationTx } from '@zerospin/core/contracts/applyOperationTx';
import type { IEvaluatedAggregateCommand } from '@zerospin/core/contracts/evaluatedAggregateCommand';
import type { IEvaluatedServiceCommand } from '@zerospin/core/contracts/evaluatedServiceCommand';
import { makeContractReadDb } from '@zerospin/core/contracts/make/makeContractReadDb';
import { makeRecordingOperations } from '@zerospin/core/contracts/runContractProgram';
import type { IContractOutput } from '@zerospin/core/contracts/types';
import {
  withCommandEvaluationClock,
  withLocalEvaluationContext,
} from '@zerospin/core/contracts/withCommandEvaluationClock';
import type { ITx } from '@zerospin/core/drizzle/types';
import { resolveModels } from '@zerospin/core/models/selectionModels';
import { makeZerospinError } from '@zerospin/error';
import { makeShapeCodecs } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import {
  makeActorScheduleOperations,
  retireEvaluatedActorSchedule,
} from './applyActorSchedules.js';

/** A failed read stays attached to the surrounding projection transaction. */
export function runEvaluatedCommandHook(
  props: IActorAuthorizationOwner & {
    tx: ITx;
    command: IEvaluatedAggregateCommand | IEvaluatedServiceCommand;
    identity: Readonly<Record<string, unknown>>;
  },
) {
  const { actor, release, command, tx, identity: portableIdentity } = props;
  if (command.origin === 'scheduled' && 'schedule' in command) {
    retireEvaluatedActorSchedule({
      tx,
      schedule: command.schedule,
      actorName: actor.name,
      identity: portableIdentity,
    });
  }
  const hook = actor.onEvaluatedCommand;
  if (!hook) {
    return Effect.succeed({ _tag: 'Authorized' as const, changed: false });
  }
  const program = Effect.gen(function* () {
    const shape =
      actor.ownerWide?.identityShape ?? actor.authentication?.identity;
    if (!shape) return yield* makeZerospinError('actor-capability-mismatch');
    const identity = yield* Schema.decodeUnknownEffect(
      makeShapeCodecs(shape).portableCompleteCodec,
    )(portableIdentity, { onExcessProperty: 'error' }).pipe(Effect.orDie);
    const result = actor.ownerWide
      ? { _tag: 'Authorized' as const, access: {} }
      : yield* authorizeActorAtEvaluation({ ...props, db: tx, identity });
    if (result._tag === 'ActorAccessDenied') return result;

    const { models: _ownerModels, ...sources } = resolveModels(release);
    const recorded: IContractOutput[] = [];
    yield* Effect.suspend(() =>
      hook({
        command,
        identity,
        access: result.access,
        db: makeContractReadDb({
          db: tx,
          models: actor.db.models,
          ...sources,
          queryDb: actor.db,
          fenceRequiredRows: true,
        }),
        operations: makeRecordingOperations(actor.operations ?? {}, recorded),
        ...makeActorScheduleOperations({
          tx,
          sourceIndex:
            'aggregateIndex' in command
              ? command.aggregateIndex
              : command.serviceIndex,
          contracts: actor.scheduledContracts,
        }),
      }),
    ).pipe(withLocalEvaluationContext);
    for (const operation of recorded) {
      if (
        !('model' in operation) ||
        actor.ownedModels?.[operation.model.modelName] !== operation.model
      ) {
        return yield* makeZerospinError('projection-operation-model-mismatch');
      }
      yield* applyDeferredOperationTx({
        tx,
        operation,
        appliedAt: command.outcome.finalizedAt,
      });
    }
    return { _tag: 'Authorized' as const, changed: recorded.length > 0 };
  });
  return withCommandEvaluationClock(program, command.outcome.finalizedAt);
}
