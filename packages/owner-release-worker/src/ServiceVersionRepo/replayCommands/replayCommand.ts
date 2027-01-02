import {
  prepareFactFields,
  receivingActorFacts,
  type PreparedFactFieldsSchema,
} from '@zerospin/core/actor/adaptActorFacts';
import { AdapterRefused } from '@zerospin/core/contracts/AdapterRefused';
import { withCommandEvaluationClock } from '@zerospin/core/contracts/withCommandEvaluationClock';
import { findExecutionPredecessor } from '@zerospin/core/declaration/executionContracts';
import type { IDb } from '@zerospin/core/drizzle/types';
import { ServiceReleaseSchema } from '@zerospin/core/service/make/makeService';
import { System } from '@zerospin/core/system/System';
import { getByKeyOrThrow } from '@zerospin/core/utils/getByKeyOrThrow';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import {
  ensureZerospinError,
  makeZerospinError,
  mapParseError,
} from '@zerospin/error';
import type { IRecoveryRegistry } from '@zerospin/system-worker/makeRecoveryRegistry/makeRecoveryRegistry';
import { ServiceChains } from '@zerospin/system-worker/repoServices/ServiceChains';
import type { IServiceCommandOccurrence } from '@zerospin/system-worker/ServiceChain/types';
import {
  PreparedServiceReplayInputSchema,
  prepareServiceReplaySource,
  validateServiceReplayDecision,
  type IPreparedServiceReplayInput,
} from '@zerospin/system-worker/serviceReplayAdapter/prepareServiceReplaySource';
import { findServiceExecutionContract } from '@zerospin/system-worker/ServiceVersionRepo/utils/findServiceExecutionContract';
import type * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import type * as Semaphore from 'effect/Semaphore';
import { isEqual } from 'es-toolkit';

import { findEvaluatedCommand } from '../findEvaluatedCommand.js';
import { materializeCommandTx } from '../materializeCommandTx.js';
import { readEvaluatedCommand } from '../readEvaluatedCommand.js';
import { readServiceMaterializationHead } from '../readServiceMaterializationHead.js';
import type { IPreparedReceivingServiceFacts } from '../utils/resolveServiceExecution.js';
import { validateCommandIdentity } from '../validateCommandIdentity.js';

/**
 * ServiceVersionRepo consumes finalized input for one release. A retained result
 * must reproduce this release’s state even if the authored program has changed.
 *
 * 1. Check finalization and local progress.
 * 2. Look for this release’s previous output.
 * 3. Prepare fresh input outside the execution permit.
 * 4. Restore or evaluate, then verify the committed identity.
 */
export const replayCommand = Effect.fn('ServiceVersionRepo.replayCommand')(
  function* (props: {
    db: IDb;
    key: {
      systemId: string;
      serviceName: string;
      serviceVersion: number;
    };
    command: IServiceCommandOccurrence;
    execution: Semaphore.Semaphore;
    commitWithRecovery: IRecoveryRegistry['commitWithRecovery'];
    captureActorDiscoveries?: Parameters<
      typeof materializeCommandTx
    >[1]['captureActorDiscoveries'];
    source: 'pull' | 'push';
  }) {
    const { db, key, command, execution, commitWithRecovery, source } = props;

    // 1 — A redelivery below the head must agree with a saved command. The
    // head alone cannot prove that the input at this position matches.
    if (command.origin !== 'subscription' && command.outcome === null) {
      return yield* makeZerospinError('service-replay-command-pending');
    }
    if (command.origin !== 'subscription') {
      yield* validateServiceReplayDecision(command);
    }
    if (source !== 'pull') {
      yield* validateCommandIdentity(undefined, command, key);
    }
    if (
      command.serviceIndex <= readServiceMaterializationHead(db).serviceIndex
    ) {
      yield* readEvaluatedCommand({
        db,
        key,
        serviceIndex: command.serviceIndex,
        command,
      });
      return;
    }

    // 2 — The original release already committed before the Chain finalized
    // the input. A missing original is a history gap.
    const retainedCommand = yield* findEvaluatedCommand({
      db,
      key,
      serviceIndex: command.serviceIndex,
      command,
    });
    if (
      retainedCommand === null &&
      command.origin !== 'subscription' &&
      command.serviceVersion === key.serviceVersion
    ) {
      return yield* makeZerospinError('service-committed-result-missing');
    }
    const system = yield* System;
    const registry = yield* getByKeyOrThrow({
      record: system.services,
      key: key.serviceName,
      recordKind: 'services',
    });
    const serviceRelease = yield* getByKeyOrThrow({
      record: registry.releases,
      key: key.serviceVersion,
      recordKind: 'listed versions',
    });

    // 3 — Prepare input from the exact source declaration. Fetch through the
    // release boundary when that declaration is unavailable locally.
    // A transport failure must leave the local cursor unchanged.
    let preparedReplayInput: IPreparedServiceReplayInput | undefined;
    let preparedReceivingFacts: IPreparedReceivingServiceFacts | undefined;
    if (command.origin !== 'subscription') {
      const sourceRelease = registry.releases[command.serviceVersion];
      const predecessor = findExecutionPredecessor(
        serviceRelease,
        command.serviceVersion,
      );
      const localSource =
        sourceRelease !== undefined &&
        (!('actorName' in command) ||
          sourceRelease.actors[command.actorName]?.version ===
            command.actorVersion);
      if (
        retainedCommand === null &&
        localSource &&
        command.actorAccess?._tag === 'ActorAccessDenied'
      ) {
        preparedReplayInput = yield* prepareServiceReplaySource(sourceRelease, {
          command,
          receivingActorVersion: null,
          receivingContractVersion:
            findServiceExecutionContract(serviceRelease, command)?.version ??
            null,
        });
      } else if (
        retainedCommand === null &&
        // The child's original operation and codec are available in this build.
        (command.origin !== 'continuation' || predecessor === undefined) &&
        !localSource
      ) {
        if (
          sourceRelease === undefined &&
          command.origin === 'direct' &&
          !('actorName' in command) &&
          Schema.is(ServiceReleaseSchema)(predecessor)
        ) {
          preparedReplayInput = yield* prepareServiceReplaySource(predecessor, {
            command,
            receivingActorVersion: null,
            receivingContractVersion:
              findServiceExecutionContract(serviceRelease, command)?.version ??
              null,
          });
        } else {
          const chain = yield* (yield* ServiceChains).getRepo({ key });
          const prepareOnChain = (
            receivingIdentity?: typeof PreparedFactFieldsSchema.Type,
          ) =>
            Effect.tryPromise({
              try: () =>
                chain.prepareServiceReplayInput({
                  systemId: key.systemId,
                  serviceName: key.serviceName,
                  serviceIndex: command.serviceIndex,
                  commandId: command.id,
                  receivingServiceVersion: key.serviceVersion,
                  ...(receivingIdentity === undefined
                    ? {}
                    : { receivingIdentity }),
                }),
              catch: error =>
                ensureZerospinError({
                  code: 'service-replay-adapter-failed',
                  error,
                }),
            }).pipe(
              Effect.timeoutOrElse({
                duration: '5 seconds',
                orElse: () =>
                  Effect.fail(
                    makeZerospinError('service-replay-adapter-timeout'),
                  ),
              }),
              Effect.flatMap(readRpcEnvelope),
              Effect.flatMap(reply =>
                Schema.decodeUnknownEffect(PreparedServiceReplayInputSchema)(
                  reply,
                  {
                    onExcessProperty: 'error',
                  },
                ).pipe(
                  mapParseError({
                    code: 'service-replay-adapter-output-invalid',
                    prefix: 'Invalid Service replay adapter output',
                  }),
                ),
              ),
            );
          preparedReplayInput = yield* prepareOnChain();
          if (preparedReplayInput._tag === 'AwaitingReceivingIdentity') {
            const { actorClaims } = preparedReplayInput;
            const actor =
              'actorName' in command
                ? serviceRelease.actors[command.actorName]
                : undefined;
            const contract = findServiceExecutionContract(
              serviceRelease,
              command,
            );
            if (
              !('actorName' in command) ||
              command.outcome === null ||
              command.actorAccess?._tag !== 'Authorized' ||
              actor === undefined ||
              actor.version <= command.actorVersion ||
              contract === undefined ||
              contract.version >= command.contractVersion
            ) {
              return yield* makeZerospinError(
                'service-replay-prepared-input-invalid',
              );
            }
            const facts = yield* Effect.result(
              withCommandEvaluationClock(
                receivingActorFacts({
                  actor,
                  fromVersion: command.actorVersion,
                  original: actorClaims,
                  originalAccess: command.actorAccess.access,
                }),
                command.outcome.finalizedAt,
              ),
            );
            if (facts._tag === 'Failure') {
              if (facts.failure !== AdapterRefused) {
                return yield* Effect.fail(facts.failure);
              }
              preparedReplayInput = {
                _tag: 'ActorAdapterRefused',
                actorVersion: actor.version,
              };
            } else {
              if (facts.success.identity === undefined) {
                return yield* makeZerospinError(
                  'service-replay-prepared-input-invalid',
                );
              }
              preparedReplayInput = yield* prepareOnChain(
                prepareFactFields(facts.success.identity),
              );
              if (preparedReplayInput._tag === 'Prepared') {
                if (!isEqual(preparedReplayInput.actorClaims, actorClaims)) {
                  return yield* makeZerospinError(
                    'service-replay-prepared-input-invalid',
                  );
                }
                preparedReceivingFacts = facts.success;
              } else if (preparedReplayInput._tag !== 'Unsupported') {
                return yield* makeZerospinError(
                  'service-replay-prepared-input-invalid',
                );
              }
            }
          }
        }
      }
    }
    const context: Context.Context<unknown> = yield* Effect.context<unknown>();

    // 4 — materializeCommandTx rechecks the head under the permit. If a
    // concurrent delivery won, compare its retained output after release.
    const committed = yield* execution.withPermits(1)(
      materializeCommandTx(db, {
        row: command,
        captureActorDiscoveries: props.captureActorDiscoveries,
        commitWithRecovery,
        serviceRelease,
        key,
        mode: 'replay',
        retainedCommand,
        preparedReplayInput,
        preparedReceivingFacts,
      }).pipe(Effect.provideContext(context)),
    );
    if (committed === undefined) {
      yield* readEvaluatedCommand({
        db,
        key,
        serviceIndex: command.serviceIndex,
        command,
      });
    } else {
      yield* validateCommandIdentity(command, committed, key);
    }
  },
  Effect.scoped,
);
