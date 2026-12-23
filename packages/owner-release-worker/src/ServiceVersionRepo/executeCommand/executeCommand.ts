import type { IDb } from '@zerospin/core/drizzle/types';
import type { IAnyServiceRelease } from '@zerospin/core/service/types';
import { System } from '@zerospin/core/system/System';
import { getByKeyOrThrow } from '@zerospin/core/utils/getByKeyOrThrow';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeZerospinError } from '@zerospin/error';
import type { IRecoveryRegistry } from '@zerospin/system-worker/makeRecoveryRegistry/makeRecoveryRegistry';
import type { IServiceCommandOccurrence } from '@zerospin/system-worker/ServiceChain/types';
import { env } from 'cloudflare:workers';
import type * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import type * as Semaphore from 'effect/Semaphore';

import { materializeCommandTx } from '../materializeCommandTx.js';
import { readEvaluatedCommand } from '../readEvaluatedCommand.js';
import { readServiceMaterializationHead } from '../readServiceMaterializationHead.js';
import type { replayCommand } from '../replayCommands/replayCommand.js';
import type { replayCommandsFanoutSubscriber } from '../replayCommandsFanoutSubscriber/replayCommandsFanoutSubscriber.js';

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
 * 3. Replay through the predecessor.
 * 4. Recheck progress and select the executing release.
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
    if (command.serviceVersion !== key.serviceVersion) {
      return yield* makeZerospinError('service-original-version-mismatch');
    }
    if (command.outcome !== null) {
      return yield* makeZerospinError('service-original-delivery-invalid');
    }
    if (
      !Number.isSafeInteger(command.serviceIndex) ||
      command.serviceIndex < 1
    ) {
      return yield* makeZerospinError('service-execution-gap');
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

    // 3 — Catch-up takes the same execution permit. Await it before entering
    // the critical section and leave this pending position to the original.
    yield* Effect.promise(() => replayThrough(command.serviceIndex - 1)).pipe(
      Effect.flatMap(readRpcEnvelope),
    );
    const context: Context.Context<unknown> = yield* Effect.context<unknown>();

    // 4 — Only a fresh original needs build selection. A missing execution
    // authority cannot fall back to a different build.
    const committed = yield* execution.withPermits(1)(
      Effect.gen(function* () {
        if (
          command.serviceIndex <=
          readServiceMaterializationHead(db).serviceIndex
        ) {
          return;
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
        return yield* materializeCommandTx(db, {
          row: command,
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
