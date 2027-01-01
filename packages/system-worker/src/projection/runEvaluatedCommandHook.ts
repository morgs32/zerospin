import { authorizeActor } from '@zerospin/core/actor/authorizeActor';
import { applyDeferredOperationTx } from '@zerospin/core/contracts/applyOperationTx';
import { makeContractReadDb } from '@zerospin/core/contracts/make/makeContractReadDb';
import { makeRecordingOperations } from '@zerospin/core/contracts/runContractProgram';
import type { IContractOutput } from '@zerospin/core/contracts/types';
import { withCommandEvaluationClock } from '@zerospin/core/contracts/withCommandEvaluationClock';
import type { ITx } from '@zerospin/core/drizzle/types';
import { resolveModels } from '@zerospin/core/models/selectionModels';
import { makeZerospinError } from '@zerospin/error';
import { makeShapeCodecs } from '@zerospin/shapes';
import * as Clock from 'effect/Clock';
import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import type { IEvaluatedAggregateCommand } from '../AggregateVersionChain/evaluatedAggregateCommand.js';
import type { IEvaluatedServiceCommand } from '../ServiceVersionChain/evaluatedServiceCommand.js';

/** A failed read stays attached to the surrounding projection transaction. */
export function runEvaluatedCommandHook(
  props: (
    | Omit<
        Extract<Parameters<typeof authorizeActor>[0], { aggregateId: string }>,
        'db' | 'facts' | 'readAggregateApi'
      >
    | Omit<
        Exclude<Parameters<typeof authorizeActor>[0], { aggregateId: string }>,
        'db' | 'facts' | 'readAggregateApi'
      >
  ) & {
    tx: ITx;
    command: IEvaluatedAggregateCommand | IEvaluatedServiceCommand;
    identity: Readonly<Record<string, unknown>>;
  },
) {
  const { actor, release, command, tx } = props;
  const hook = actor.onEvaluatedCommand;
  if (!hook) return Effect.succeed(false);
  const program = Effect.gen(function* () {
    const shape =
      actor.ownerWide?.identityShape ?? actor.authentication?.identity;
    if (!shape) return yield* makeZerospinError('actor-capability-mismatch');
    const identity = yield* Schema.decodeUnknownEffect(
      makeShapeCodecs(shape).portableCompleteCodec,
    )(props.identity, { onExcessProperty: 'error' }).pipe(Effect.orDie);
    const result = actor.ownerWide
      ? { _tag: 'Authorized' as const, access: {} }
      : yield* authorizeActor({
          ...props,
          db: tx,
          facts: { identity },
          positional: true,
          readAggregateApi: () =>
            Effect.fail(makeZerospinError('admission-policy-invalid')),
        });
    if (result._tag === 'ActorAccessDenied') return false;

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
      }),
    ).pipe(
      Effect.updateContext<never, Effect.Services<ReturnType<typeof hook>>>(
        context =>
          Context.makeUnsafe(
            new Map([[Clock.Clock.key, Context.get(context, Clock.Clock)]]),
          ),
      ),
    );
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
    return recorded.length > 0;
  });
  return withCommandEvaluationClock(program, command.outcome.finalizedAt);
}
