import {
  authorizeActor,
  authorizeScheduledActor,
} from '@zerospin/core/actor/authorizeActor';
import { decodeScheduledActorIdentity } from '@zerospin/core/actor/decodeScheduledActorIdentity';
import { AdmittedServiceCommandSchema } from '@zerospin/core/contracts/CommandSchema';
import type { IDb } from '@zerospin/core/drizzle/types';
import type { IAnyServiceRelease } from '@zerospin/core/service/types';
import { System } from '@zerospin/core/system/System';
import { getByKeyOrThrow } from '@zerospin/core/utils/getByKeyOrThrow';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeZerospinError } from '@zerospin/error';
import { readAggregateApi } from '@zerospin/system-worker/AggregateVersionRepo/readAggregateApi';
import type { IRecoveryRegistry } from '@zerospin/system-worker/makeRecoveryRegistry/makeRecoveryRegistry';
import { ServiceChains } from '@zerospin/system-worker/repoServices/ServiceChains';
import type { IServiceCommandOccurrence } from '@zerospin/system-worker/ServiceChain/types';
import { decodeAndValidateActorClaims } from '@zerospin/system-worker/ServiceVersionRepo/utils/decodeAndValidateActorClaims';
import { env } from 'cloudflare:workers';
import * as Cause from 'effect/Cause';
import type * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Schema from 'effect/Schema';
import type * as Semaphore from 'effect/Semaphore';

import { materializeCommandTx } from '../materializeCommandTx.js';
import { readEvaluatedCommand } from '../readEvaluatedCommand.js';
import { readServiceMaterializationHead } from '../readServiceMaterializationHead.js';
import type { replayCommand } from '../replayCommands/replayCommand.js';
import type { replayCommandsFanoutSubscriber } from '../replayCommandsFanoutSubscriber/replayCommandsFanoutSubscriber.js';
import { validateCommandIdentity } from '../validateCommandIdentity.js';

declare global {
  namespace Cloudflare {
    interface Env {
      ZEROSPIN_SERVICE_EXECUTION?: {
        startServiceExecution(serviceIndex: number): Promise<string>;
      };
    }
  }
}

type IReplaySubscriber = Effect.Success<
  ReturnType<
    typeof replayCommandsFanoutSubscriber<
      Effect.Error<ReturnType<typeof replayCommand>>,
      never
    >
  >
>;

/**
 * ServiceVersionRepo returns the evaluated original to ServiceChain through
 * executeCommandSubscriber. A lost reply can leave this release ahead of the Chain.
 *
 * 1. Validate the addressed original.
 * 2. Recover an already committed result.
 * 3. Verify the admitted continuation and replay through its predecessor.
 * 4. Recheck progress, select the release and authorize a fresh original.
 * 5. Return the committed command or recover the racing result.
 */
export const executeCommand = Effect.fn('ServiceVersionRepo.executeCommand')(
  function* (props: {
    db: IDb;
    key: {
      systemId: string;
      serviceName: string;
      serviceVersion: number;
    };
    command: IServiceCommandOccurrence;
    builds?: ReadonlyMap<string, IAnyServiceRelease> | undefined;
    execution: Semaphore.Semaphore;
    commitWithRecovery: IRecoveryRegistry['commitWithRecovery'];
    captureMemberships?: Parameters<
      typeof materializeCommandTx
    >[1]['captureMemberships'];
    replayThrough(index: number): ReturnType<IReplaySubscriber['catchup']>;
  }) {
    const {
      db,
      key,
      command,
      execution,
      commitWithRecovery,
      builds,
      replayThrough,
    } = props;

    // 1 — A finalized command belongs to replay, even on its original release.
    if (command.serviceName !== key.serviceName) {
      return yield* makeZerospinError('service-command-owner-mismatch');
    }
    if (
      command.origin === 'subscription' ||
      command.serviceVersion !== key.serviceVersion
    ) {
      return yield* makeZerospinError('service-original-version-mismatch');
    }
    if (
      !Number.isSafeInteger(command.serviceIndex) ||
      command.serviceIndex < 1
    ) {
      return yield* makeZerospinError('service-execution-gap');
    }

    if (
      command.outcome !== null ||
      command.actorAccess !== undefined ||
      Schema.decodeUnknownResult(Schema.toType(AdmittedServiceCommandSchema))(
        command,
        { onExcessProperty: 'error' },
      )._tag === 'Failure'
    ) {
      return yield* makeZerospinError('service-original-delivery-invalid');
    }

    // 2 — Look up the exact output before resolving any current declarations.
    // A missing result cannot justify running the program again.
    if (
      command.serviceIndex <= readServiceMaterializationHead(db).serviceIndex
    ) {
      return yield* readEvaluatedCommand({
        db,
        key,
        serviceIndex: command.serviceIndex,
        command,
      });
    }

    // 3 — The declaration identifies the program. Only the admitted child
    // proves which operation supplied its frozen input.
    if (command.origin === 'continuation') {
      const chain = yield* (yield* ServiceChains).getRepo({ key });
      const admitted = yield* Effect.promise(() =>
        chain.getServiceCommand({ serviceIndex: command.serviceIndex }),
      ).pipe(Effect.flatMap(readRpcEnvelope));
      if (!admitted) {
        return yield* makeZerospinError('service-command-identity-mismatch');
      }
      yield* validateCommandIdentity(admitted, command, key);
    }

    // Catch-up takes the same execution permit. Keep its result until we can
    // check whether another delivery committed this command while it ran.
    const catchup = yield* Effect.promise(() =>
      replayThrough(command.serviceIndex - 1),
    ).pipe(Effect.flatMap(readRpcEnvelope), Effect.exit);
    if (Exit.isFailure(catchup) && Cause.hasInterrupts(catchup.cause)) {
      return yield* Effect.failCause(catchup.cause);
    }
    const context: Context.Context<unknown> = yield* Effect.context<unknown>();

    // 4 — Only a fresh original needs build selection. A missing execution
    // authority cannot fall back to a different build.
    const committed = yield* execution.withPermits(1)(
      Effect.gen(function* () {
        const { serviceIndex } = readServiceMaterializationHead(db);
        if (command.serviceIndex <= serviceIndex) return;
        if (Exit.isFailure(catchup)) {
          return yield* Effect.failCause(catchup.cause);
        }
        if (command.serviceIndex !== serviceIndex + 1) {
          return yield* makeZerospinError('service-execution-gap');
        }
        let serviceRelease: IAnyServiceRelease;
        if (builds === undefined) {
          const system = yield* System;
          const registry = yield* getByKeyOrThrow({
            record: system.services,
            key: key.serviceName,
            recordKind: 'services',
          });
          serviceRelease = yield* getByKeyOrThrow({
            record: registry.releases,
            key: key.serviceVersion,
            recordKind: 'listed versions',
          });
        } else {
          const authority = env.ZEROSPIN_SERVICE_EXECUTION;
          if (authority === undefined) {
            return yield* makeZerospinError(
              'service-execution-authority-unavailable',
            );
          }
          const buildId = yield* Effect.tryPromise({
            try: () => authority.startServiceExecution(command.serviceIndex),
            catch: cause =>
              makeZerospinError({
                code: 'service-execution-authority-unavailable',
                cause: String(cause),
              }),
          });
          const build = builds.get(buildId);
          if (build === undefined) {
            return yield* makeZerospinError(
              'service-execution-build-unavailable',
            );
          }
          serviceRelease = build;
        }
        let row = command;
        let originalActorClaims: Readonly<Record<string, unknown>> | undefined;
        if ('schedule' in command) {
          const { schedule } = command;
          const actor = serviceRelease.actors[schedule.actorName];
          if (!actor || actor.version !== schedule.actorVersion) {
            return yield* makeZerospinError('actor-version-unsupported');
          }
          const identity = yield* decodeScheduledActorIdentity(actor, schedule);
          const actorAccess = actor.ownerWide
            ? { _tag: 'Authorized' as const, access: {} }
            : yield* authorizeScheduledActor(db, {
                release: serviceRelease,
                actor,
                identity,
              });
          row = { ...command, actorAccess };
        } else if ('claims' in command) {
          const actor = serviceRelease.actors[command.actorName];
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
            release: serviceRelease,
            actor,
            db,
            facts: originalActorClaims,
            readAggregateApi: readAggregateApi({
              serviceName: key.serviceName,
              serviceVersion: key.serviceVersion,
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
          serviceRelease,
          key,
          mode: 'original',
        }).pipe(Effect.provideContext(context));
      }),
    );

    // 5 — Publication may have removed the outbox row. Read ServiceVersionChain
    // outside the permit if the local result has already moved.
    if (committed === undefined) {
      return yield* readEvaluatedCommand({
        db,
        key,
        serviceIndex: command.serviceIndex,
        command,
      });
    }
    return committed;
  },
  Effect.scoped,
);
