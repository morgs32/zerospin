import { AggregateChainedCommandSchema } from '@zerospin/core/contracts/CommandSchema';
import type { IDb } from '@zerospin/core/drizzle/types';
import { System } from '@zerospin/core/system/System';
import { getByKeyOrThrow } from '@zerospin/core/utils/getByKeyOrThrow';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeZerospinError } from '@zerospin/error';
import type { IAdmittedAggregateCommand } from '@zerospin/system-worker/AggregateChain/types';
import { materializeCommandTx } from '@zerospin/system-worker/AggregateVersionRepo/materializeCommandTx';
import { readAggregateMaterializationHead } from '@zerospin/system-worker/AggregateVersionRepo/readAggregateMaterializationHead';
import type { IRecoveryRegistry } from '@zerospin/system-worker/makeRecoveryRegistry/makeRecoveryRegistry';
import { AggregateChains } from '@zerospin/system-worker/repoServices/AggregateChains';
import type * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import type * as Semaphore from 'effect/Semaphore';

import type { makeSessionAccessCheck } from '../makeSessionAccessCheck.js';
import { readEvaluatedCommand } from '../readEvaluatedCommand/readEvaluatedCommand.js';
import type { replayCommand } from '../replayCommands/replayCommand.js';
import type { replayCommandsFanoutSubscriber } from '../replayCommandsFanoutSubscriber/replayCommandsFanoutSubscriber.js';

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
 * 3. Replay through the predecessor.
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
  checkSessionAccess: ReturnType<typeof makeSessionAccessCheck>;
  execution: Semaphore.Semaphore;
  commitWithRecovery: IRecoveryRegistry['commitWithRecovery'];
  replayThrough(index: number): ReturnType<IReplaySubscriber['catchup']>;
}) {
  const {
    db,
    key,
    command,
    execution,
    commitWithRecovery,
    replayThrough,
    checkSessionAccess,
  } = props;

  // 1 — Only this Aggregate instance and release may execute the pending input.
  if (
    command.aggregateName !== key.aggregateName ||
    command.aggregateId !== key.aggregateId
  ) {
    return yield* makeZerospinError('aggregate-command-owner-mismatch');
  }
  if (command.aggregateVersion !== key.aggregateVersion) {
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
    (command.payload === null) !== (command.payloadFailure !== undefined) ||
    !Schema.is(Schema.toType(AggregateChainedCommandSchema))({
      ...command,
      dispositionChainHash: null,
    })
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

  // 3 — Catch-up takes the same execution permit. Await it before entering
  // the critical section and leave this pending position to the original.
  yield* Effect.promise(() => replayThrough(command.aggregateIndex - 1)).pipe(
    Effect.flatMap(readRpcEnvelope),
  );
  const context: Context.Context<unknown> = yield* Effect.context<unknown>();

  // 4 — Another delivery may have committed during catch-up. Only a fresh
  // original needs a session decision against the current grant.
  const committed = yield* execution.withPermits(1)(
    Effect.gen(function* () {
      const { aggregateIndex } = readAggregateMaterializationHead(db);
      if (command.aggregateIndex <= aggregateIndex) return;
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
      let accessGranted = true;
      if (
        command.kind === 'actor' &&
        aggregateRelease.actors[command.actorName]?.sessionAccess
      ) {
        const { actorName, nodeId, claims } = command;
        const userId = claims.userId;
        if (typeof userId !== 'string' || !userId) {
          return yield* makeZerospinError(
            'aggregate-original-delivery-invalid',
          );
        }
        const accessSince = yield* checkSessionAccess({ actorName, userId });
        const chain = yield* (yield* AggregateChains).getRepo({ key });
        accessGranted = yield* Effect.promise(() =>
          chain.applyOriginalSessionAccess({
            actorName,
            userId,
            nodeId,
            accessSince,
          }),
        ).pipe(Effect.flatMap(readRpcEnvelope));
      }
      return yield* materializeCommandTx(db, {
        accessGranted,
        row: command,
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
