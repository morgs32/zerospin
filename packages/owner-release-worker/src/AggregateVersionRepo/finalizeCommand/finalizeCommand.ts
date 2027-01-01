import {
  authorizeActor,
  authorizeScheduledActor,
} from '@zerospin/core/actor/authorizeActor';
import { decodeScheduledActorIdentity } from '@zerospin/core/actor/decodeScheduledActorIdentity';
import { AdmittedAggregateCommandSchema } from '@zerospin/core/contracts/CommandSchema';
import type { IDb } from '@zerospin/core/drizzle/types';
import { System } from '@zerospin/core/system/System';
import { getByKeyOrThrow } from '@zerospin/core/utils/getByKeyOrThrow';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeZerospinError } from '@zerospin/error';
import type { IAdmittedAggregateCommand } from '@zerospin/system-worker/AggregateChain/types';
import { materializeCommandTx } from '@zerospin/system-worker/AggregateVersionRepo/materializeCommandTx';
import { readAggregateApi } from '@zerospin/system-worker/AggregateVersionRepo/readAggregateApi';
import { readAggregateMaterializationHead } from '@zerospin/system-worker/AggregateVersionRepo/readAggregateMaterializationHead';
import { decodeAndValidateActorClaims } from '@zerospin/system-worker/AggregateVersionRepo/utils/decodeAndValidateActorClaims';
import type { IRecoveryRegistry } from '@zerospin/system-worker/makeRecoveryRegistry/makeRecoveryRegistry';
import { AggregateChains } from '@zerospin/system-worker/repoServices/AggregateChains';
import * as Cause from 'effect/Cause';
import type * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Schema from 'effect/Schema';
import type * as Semaphore from 'effect/Semaphore';

import { readEvaluatedCommand } from '../readEvaluatedCommand/readEvaluatedCommand.js';
import type { replayCommand } from '../replayCommands/replayCommand.js';
import type { replayCommandsFanoutSubscriber } from '../replayCommandsFanoutSubscriber/replayCommandsFanoutSubscriber.js';
import { validateCommandIdentity } from '../validateCommandIdentity.js';

type IReplaySubscriber = Effect.Success<
  ReturnType<
    typeof replayCommandsFanoutSubscriber<
      Effect.Error<ReturnType<typeof replayCommand>>,
      never
    >
  >
>;

/**
 * AggregateVersionRepo returns the evaluated original to AggregateChain through
 * finalizeCommandSubscriber. A lost reply can leave this release ahead of the Chain.
 *
 * 1. Validate the addressed original.
 * 2. Recover an already committed result.
 * 3. Verify the admitted continuation and replay through its predecessor.
 * 4. Recheck progress and protected access before materializing.
 * 5. Return the committed command or recover the racing result.
 */
export const finalizeCommand = Effect.fn(
  'AggregateVersionRepo.finalizeCommand',
)(function* (props: {
  db: IDb;
  key: {
    systemId: string;
    aggregateId: string;
    aggregateName: string;
    aggregateVersion: number;
  };
  command: IAdmittedAggregateCommand;
  execution: Semaphore.Semaphore;
  commitWithRecovery: IRecoveryRegistry['commitWithRecovery'];
  captureMemberships?: Parameters<
    typeof materializeCommandTx
  >[1]['captureMemberships'];
  replayThrough(index: number): ReturnType<IReplaySubscriber['catchup']>;
}) {
  const { db, key, command, execution, commitWithRecovery, replayThrough } =
    props;

  // 1 — Only this Aggregate instance and release may execute the pending input.
  if (
    command.aggregateName !== key.aggregateName ||
    command.aggregateId !== key.aggregateId
  ) {
    return yield* makeZerospinError('aggregate-command-owner-mismatch');
  }
  if (
    command.origin === 'subscription' ||
    command.aggregateVersion !== key.aggregateVersion
  ) {
    return yield* makeZerospinError('aggregate-original-version-mismatch');
  }
  if (
    !Number.isSafeInteger(command.aggregateIndex) ||
    command.aggregateIndex < 1
  ) {
    return yield* makeZerospinError('aggregate-execution-gap');
  }
  if (
    command.outcome !== null ||
    command.actorAccess !== undefined ||
    Schema.decodeUnknownResult(Schema.toType(AdmittedAggregateCommandSchema))(
      command,
      { onExcessProperty: 'error' },
    )._tag === 'Failure'
  ) {
    return yield* makeZerospinError('aggregate-original-delivery-invalid');
  }

  // 2 — Look up the exact output before resolving any current declarations.
  // A missing result cannot justify running the program again.
  if (
    command.aggregateIndex <=
    readAggregateMaterializationHead(db).aggregateIndex
  ) {
    return yield* readEvaluatedCommand({
      db,
      key,
      command,
      aggregateIndex: command.aggregateIndex,
    });
  }

  // 3 — The declaration identifies the program. Only the admitted child
  // proves which operation supplied its frozen input.
  if (command.origin === 'continuation') {
    const chain = yield* (yield* AggregateChains).getRepo({ key });
    const admitted = yield* Effect.promise(() =>
      chain.getAggregateCommand({ aggregateIndex: command.aggregateIndex }),
    ).pipe(Effect.flatMap(readRpcEnvelope));
    if (!admitted) {
      return yield* makeZerospinError('aggregate-command-identity-mismatch');
    }
    yield* validateCommandIdentity(admitted, command, key);
  }

  // Catch-up takes the same execution permit. Await it before entering
  // the critical section and leave this pending position to the original.
  const catchup = yield* Effect.promise(() =>
    replayThrough(command.aggregateIndex - 1),
  ).pipe(Effect.flatMap(readRpcEnvelope), Effect.exit);
  if (Exit.isFailure(catchup) && Cause.hasInterrupts(catchup.cause)) {
    return yield* Effect.failCause(catchup.cause);
  }
  const context: Context.Context<unknown> = yield* Effect.context<unknown>();

  // 4 — Another delivery can commit while this catch-up is in flight, even
  // if its reply fails. Only an uncommitted attempt needs successful catch-up
  // and a fresh access check.
  const committed = yield* execution.withPermits(1)(
    Effect.gen(function* () {
      const { aggregateIndex } = readAggregateMaterializationHead(db);
      if (command.aggregateIndex <= aggregateIndex) return;
      if (Exit.isFailure(catchup)) {
        return yield* Effect.failCause(catchup.cause);
      }
      if (command.aggregateIndex !== aggregateIndex + 1) {
        return yield* makeZerospinError('aggregate-execution-gap');
      }
      const system = yield* System;
      const registry = yield* getByKeyOrThrow({
        record: system.aggregates,
        key: key.aggregateName,
        recordKind: 'aggregates',
      });
      const aggregateRelease = yield* getByKeyOrThrow({
        record: registry.releases,
        key: key.aggregateVersion,
        recordKind: 'listed versions',
      });
      let row = command;
      let originalActorClaims: Readonly<Record<string, unknown>> | undefined;
      if ('schedule' in command) {
        const { schedule } = command;
        const actor = aggregateRelease.actors[schedule.actorName];
        if (!actor || actor.version !== schedule.actorVersion) {
          return yield* makeZerospinError('actor-version-unsupported');
        }
        const identity = yield* decodeScheduledActorIdentity(actor, schedule);
        const actorAccess = actor.ownerWide
          ? { _tag: 'Authorized' as const, access: {} }
          : yield* authorizeScheduledActor(db, {
              release: aggregateRelease,
              actor,
              identity,
              aggregateId: key.aggregateId,
            });
        row = { ...command, actorAccess };
      } else if ('claims' in command) {
        const actor = aggregateRelease.actors[command.actorName];
        if (!actor || actor.version !== command.actorVersion) {
          return yield* makeZerospinError('actor-version-unsupported');
        }
        originalActorClaims = yield* decodeAndValidateActorClaims(
          command,
          actor,
        );
        if (!originalActorClaims) {
          return yield* makeZerospinError('admission-policy-invalid');
        }
        const actorAccess = yield* authorizeActor({
          release: aggregateRelease,
          actor,
          db,
          aggregateId: key.aggregateId,
          facts: originalActorClaims,
          readAggregateApi: readAggregateApi({
            aggregateName: key.aggregateName,
            aggregateVersion: key.aggregateVersion,
            actorName: command.actorName,
          }),
        });
        row = { ...command, actorAccess };
      }
      return yield* materializeCommandTx(db, {
        originalActorClaims,
        row,
        captureMemberships: props.captureMemberships,
        commitWithRecovery,
        aggregateRelease,
        key,
        mode: 'original',
      }).pipe(Effect.provideContext(context));
    }),
  );

  // 5 — Publication may have removed the outbox row. Read AggregateVersionChain
  // outside the permit if the local result has already moved.
  if (committed === undefined) {
    return yield* readEvaluatedCommand({
      db,
      key,
      command,
      aggregateIndex: command.aggregateIndex,
    });
  }
  return committed;
}, Effect.scoped);
