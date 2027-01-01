import { validateScheduledActorAccess } from '@zerospin/core/actor/ActorAccessSchema';
import { validOriginalAccess } from '@zerospin/core/actor/ActorAccessSchema';
import {
  adaptActorFacts,
  prepareDownFacts,
  prepareScheduledDownFacts,
} from '@zerospin/core/actor/adaptActorFacts';
import { decodeScheduledActorIdentity } from '@zerospin/core/actor/decodeScheduledActorIdentity';
import { resolveInitializationCommand } from '@zerospin/core/actor/resolveInitializationCommand';
import type { IAnyAggregateRelease } from '@zerospin/core/aggregate/types';
import type { IAnyAggregateActorRelease } from '@zerospin/core/aggregateActor/types';
import { AdmittedAggregateOriginalSchema } from '@zerospin/core/contracts/CommandSchema';
import { adaptPayload } from '@zerospin/core/contracts/decodeAndAdaptPayload/adaptPayload/adaptPayload';
import { decodeAndAdaptPayload } from '@zerospin/core/contracts/decodeAndAdaptPayload/decodeAndAdaptPayload';
import { DownAdapterRefused } from '@zerospin/core/contracts/DownAdapterRefused';
import { encodePayload } from '@zerospin/core/contracts/encodePayload';
import {
  isAggregateContract,
  isNonExternalContract,
} from '@zerospin/core/contracts/make/constructContractRelease';
import { payloadHistory } from '@zerospin/core/contracts/payloadHistory';
import { resolveContractVersion } from '@zerospin/core/contracts/resolveContractVersion';
import { withCommandEvaluationClock } from '@zerospin/core/contracts/withCommandEvaluationClock';
import {
  executionContracts,
  findExecutionPredecessor,
  type IExecutionDeclarations,
} from '@zerospin/core/declaration/executionContracts';
import { VersionSchema } from '@zerospin/core/declaration/VersionSchema';
import { validateIdentityPayload } from '@zerospin/core/identity/validateIdentityPayload';
import { makeZerospinError } from '@zerospin/error';
import { runSynchronousExit } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import type { IAdmittedAggregateCommand } from '../AggregateChain/types.js';
import { decodeAndValidateActorClaims } from '../AggregateVersionRepo/utils/decodeAndValidateActorClaims.js';
import type { IPreparedAggregateReplayPayload } from '../AggregateVersionRepo/utils/resolveAggregateExecution.js';
import { validateContinuationGrant } from '../commandOperations/validateContinuationGrant.js';
import {
  findOriginalSystemContract,
  usesReleaseGrant,
} from '../ownerOperations/findOriginalSystemContract.js';

export const AggregateReplaySourceRequestSchema = Schema.Struct({
  command: Schema.toType(AdmittedAggregateOriginalSchema),
  receivingActorVersion: Schema.NullOr(VersionSchema),
  receivingContractVersion: Schema.NullOr(VersionSchema),
});
export type IAggregateReplaySourceRequest =
  typeof AggregateReplaySourceRequestSchema.Type;

/** A retained predecessor can prove a trusted grant or the original continuation operation. */
export function findRetainedAggregateReplaySource(
  release: IExecutionDeclarations,
  command: IAdmittedAggregateCommand,
) {
  if (
    command.origin === 'continuation' ||
    (command.origin === 'direct' && !('actorName' in command))
  ) {
    return findExecutionPredecessor(release, command.aggregateVersion);
  }
  return undefined;
}

/** The admitted position carries an original decision only for an Actor command. */
export const validateAggregateReplayDecision = Effect.fn(
  'validateAggregateReplayDecision',
)(function* (command: IAdmittedAggregateCommand) {
  if (command.origin === 'subscription') {
    return yield* makeZerospinError('aggregate-admitted-input-invalid');
  }
  const { outcome } = command;
  if (outcome === null) {
    return yield* makeZerospinError('aggregate-replay-command-pending');
  }
  if (
    ('actorName' in command || 'schedule' in command) &&
    command.actorAccess === undefined
  ) {
    return yield* makeZerospinError('session-access-unavailable');
  }
  if (!validOriginalAccess({ ...command, outcome, operations: [] })) {
    return yield* makeZerospinError('aggregate-admitted-input-invalid');
  }
  return outcome;
});

/** Verify the original grant and facts before preparing input for replay. */
export const prepareAggregateReplayInput = Effect.fn(
  'prepareAggregateReplayInput',
)(
  function* (props: {
    release: IExecutionDeclarations & { readonly version: number };
    request: IAggregateReplaySourceRequest;
    actor: IAnyAggregateActorRelease | undefined;
  }) {
    const { release, request, actor } = props;
    const { command, receivingContractVersion, receivingActorVersion } =
      request;
    yield* validateContinuationGrant({ release, command });
    if ('actorName' in command && actor?.version !== command.actorVersion) {
      return yield* makeZerospinError('actor-version-unsupported');
    }
    let scheduledFacts;
    if ('schedule' in command) {
      if (!actor || actor.version !== command.schedule.actorVersion) {
        return yield* makeZerospinError('actor-version-unsupported');
      }
      const identity = yield* decodeScheduledActorIdentity(
        actor,
        command.schedule,
      );
      if (command.actorAccess?._tag === 'Authorized') {
        scheduledFacts = {
          identity: command.schedule.identity,
          down: yield* prepareScheduledDownFacts(
            actor,
            receivingActorVersion,
            identity,
            command.actorAccess.access,
          ),
        };
      }
      yield* validateScheduledActorAccess(
        actor.accessSchema,
        command.actorAccess,
      );
    }
    // The stable AggregateChain already validated the Agent grant at admission.
    const contract =
      'schedule' in command
        ? actor?.scheduledContracts?.[command.commandName]
        : 'actorName' in command
          ? command.origin === 'initialization'
            ? resolveInitializationCommand(actor, command.commandName)
            : actor?.contracts[command.commandName]
          : usesReleaseGrant(command)
            ? findOriginalSystemContract(release, command)
            : executionContracts(release)[command.commandName];
    if (
      command.aggregateVersion !== release.version ||
      !isAggregateContract(contract) ||
      !isNonExternalContract(contract) ||
      contract.version !== command.contractVersion
    ) {
      return yield* makeZerospinError('actor-contract-lineage-unsupported');
    }
    const actorClaims = yield* decodeAndValidateActorClaims(command, actor);
    const sourcePayload = yield* decodeAndAdaptPayload(contract, { command });
    if (actor && actorClaims) {
      yield* validateIdentityPayload({
        actor,
        contract,
        claims: actorClaims,
        payload: sourcePayload,
        requireBindings: command.origin === 'session',
      });
    }
    if (command.actorAccess?._tag === 'ActorAccessDenied') {
      return { _tag: 'Denied' } as const;
    }
    const originalAccess = command.actorAccess?.access;
    // Even an ended receiving grant cannot excuse malformed original facts.
    const sourceFacts =
      actor && actorClaims
        ? yield* adaptActorFacts({
            newest: actor,
            fromVersion: actor.version,
            toVersion: actor.version,
            original: actorClaims,
            originalAccess,
          })
        : undefined;
    let adaptedPayload = command.payload;
    if (
      receivingContractVersion !== null &&
      receivingContractVersion < command.contractVersion
    ) {
      if (
        resolveContractVersion(contract, receivingContractVersion) === undefined
      ) {
        return { _tag: 'Refused' } as const;
      }
      const payload = yield* adaptPayload(contract, {
        fromVersion: command.contractVersion,
        toVersion: receivingContractVersion,
        payload: sourcePayload,
        history: payloadHistory(command, actorClaims),
      });
      adaptedPayload = yield* encodePayload(contract, {
        version: receivingContractVersion,
        payload,
      });
    }
    return {
      _tag: 'Prepared',
      adaptedPayload,
      ...(scheduledFacts ? { scheduledFacts } : {}),
      actorClaims: sourceFacts
        ? {
            aggregateId: command.aggregateId,
            identity: sourceFacts.identity,
            claims: sourceFacts.claims,
          }
        : null,
      downFacts: yield* prepareDownFacts({
        actor,
        original: actorClaims,
        originalAccess,
        receivingActorVersion:
          receivingContractVersion === null ? null : receivingActorVersion,
      }),
      sourceHasExtension: Object.is(
        release.extensions[command.commandName]?.source,
        contract,
      ),
    } satisfies IPreparedAggregateReplayPayload;
  },
  Effect.catchIf(
    failure => failure === DownAdapterRefused,
    () => Effect.succeed({ _tag: 'Refused' } as const),
  ),
);

/** Prepare historical inputs using the original finalization clock. */
export function prepareAggregateReplaySource(
  release: IAnyAggregateRelease,
  request: IAggregateReplaySourceRequest,
) {
  const { command } = request;
  const preparation = Effect.gen(function* () {
    if (command.aggregateName !== release.name) {
      return yield* makeZerospinError(
        'aggregate-replay-adapter-source-invalid',
      );
    }
    const { finalizedAt } = yield* validateAggregateReplayDecision(command);
    return yield* withCommandEvaluationClock(
      prepareAggregateReplayInput({
        release,
        request,
        actor:
          'actorName' in command
            ? release.actors[command.actorName]
            : 'schedule' in command
              ? release.actors[command.schedule.actorName]
              : undefined,
      }),
      finalizedAt,
    );
  });
  return runSynchronousExit(preparation, Effect.runSyncExit);
}
