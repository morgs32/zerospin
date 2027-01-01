import { isAuthenticatedActorCommand } from '@zerospin/core/actor/resolveActorAdmission';
import {
  agentContractPayload,
  type IAgentResource,
} from '@zerospin/core/contracts/agentContract';
import type {
  IAggregateCommand,
  ICommandAdmissionInput,
  IServiceCommand,
} from '@zerospin/core/contracts/types';
import { isPrivateSubscriptionCommandName } from '@zerospin/core/models/selectionInput';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import { makeEffectSchema } from '@zerospin/shapes';
import * as Clock from 'effect/Clock';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

type IAdmission = ICommandAdmissionInput<
  IAggregateCommand | IServiceCommand
> & {
  hook?: string;
};

export function matchesAgentInvocation(
  command: IAdmission,
  resource: IAgentResource | undefined,
) {
  if (command.origin === 'scheduled' && 'agentName' in command) {
    return resource !== undefined && !('claims' in command);
  }
  return resource === undefined;
}

type IAdmissionGrantRequest = {
  command: IAdmission;
  systemSpec: ISystemSpec;
};

/** Match the principal to the exact release before invoking its validation RPC. */
export const resolveAdmissionGrant = Effect.fn('resolveAdmissionGrant')(
  function* (props: IAdmissionGrantRequest) {
    const { command, systemSpec } = props;
    const aggregate = 'aggregateName' in command;
    const owner = aggregate
      ? systemSpec.aggregates[command.aggregateName]
      : systemSpec.services[command.serviceName];
    const version = aggregate
      ? command.aggregateVersion
      : command.serviceVersion;
    const release = owner?.releases[version];
    const name = aggregate ? command.aggregateName : command.serviceName;
    if (!owner || release?.name !== name || release.version !== version) {
      return yield* makeZerospinError('command-admission-contract-unavailable');
    }
    const authenticated = isAuthenticatedActorCommand(command);
    let grant;
    let identityBindings;
    if (authenticated) {
      const actorVersion = release.actors[command.actorName];
      const actor =
        actorVersion === undefined
          ? undefined
          : owner.actorVersions[command.actorName]?.[actorVersion];
      if (
        actorVersion === command.actorVersion &&
        actor?.version === actorVersion &&
        actor.name === command.actorName &&
        actor.authentication !== undefined &&
        (command.origin !== 'session' || actor.session !== undefined)
      ) {
        if (command.origin === 'initialization') {
          const initializer = actor.session?.initialize;
          if (
            initializer?.commandName === command.commandName &&
            release.contracts[command.commandName] ===
              initializer.contractVersion
          ) {
            grant = initializer.contractVersion;
          }
        } else {
          grant = actor.contracts[command.commandName];
        }
        identityBindings =
          actor.identityBindings?.[command.commandName]?.identityBindings;
      }
    } else if (command.origin === 'direct' || command.origin === 'operation') {
      grant = release.trustedContracts[command.commandName];
    } else if (command.origin === 'scheduled' && 'schedule' in command) {
      if (owner.scheduleDispatcher !== version) {
        return yield* makeZerospinError('command-schedule-dispatcher-inactive');
      }
      if (command.hook === 'owner') {
        grant = release.scheduledContracts?.[command.commandName];
      } else if (command.hook?.startsWith('actor:')) {
        const actorName = command.hook.slice('actor:'.length);
        const actorVersion = release.actors[actorName];
        const actor =
          actorVersion === undefined
            ? undefined
            : owner.actorVersions[actorName]?.[actorVersion];
        if (actor?.onEvaluatedCommand) {
          grant = actor.scheduledContracts?.[command.commandName];
        }
      }
    } else if (command.origin === 'scheduled' && 'agentName' in command) {
      const agent =
        owner.agentVersions[command.agentName]?.[command.agentVersion];
      const installed = aggregate
        ? systemSpec.aggregateAgents[command.aggregateName]?.[command.agentName]
        : systemSpec.serviceAgents[command.serviceName]?.[command.agentName];
      if (
        installed?.agentVersion === command.agentVersion &&
        ('aggregateVersion' in installed
          ? installed.aggregateVersion
          : installed.serviceVersion) === version &&
        agent?.ownerReleaseVersion === version
      ) {
        grant = agent.commandSchedules[command.commandName]?.contractVersion;
      }
    }
    // Fresh user calls select their decoder through the Actor. Recorded
    // delivery still distinguishes missing declarations from withdrawn grants.
    if (authenticated && grant !== command.contractVersion) {
      return yield* makeZerospinError('command-admission-grant-invalid');
    }
    const selectedVersion = authenticated
      ? grant
      : release.contracts[command.commandName];
    const contract =
      selectedVersion === undefined
        ? undefined
        : owner.contractVersions[command.commandName]?.[selectedVersion];
    if (!contract || contract.commandName !== command.commandName) {
      return yield* makeZerospinError(
        authenticated
          ? 'command-admission-grant-invalid'
          : 'command-admission-contract-unavailable',
      );
    }
    if (
      grant !== command.contractVersion ||
      isPrivateSubscriptionCommandName(command.commandName) ||
      contract.version !== command.contractVersion ||
      !matchesAgentInvocation(command, contract.agentResource) ||
      contract.external !== undefined ||
      contract.continues !== undefined
    ) {
      return yield* makeZerospinError('command-admission-grant-invalid');
    }
    return { contract, identityBindings };
  },
);

/** Recheck the grant inside admission, including the fixed Agent payload before advancing its producer. */
export const checkAdmissionGrant = Effect.fn('checkAdmissionGrant')(function* (
  props: IAdmissionGrantRequest,
) {
  const { command } = props;
  const { contract } = yield* resolveAdmissionGrant(props);
  // Remote validation and recovery arming can both cross the deadline.
  if (
    'claims' in command &&
    typeof command.claims.expiresAt === 'number' &&
    command.claims.expiresAt <= (yield* Clock.currentTimeMillis)
  ) {
    return yield* makeZerospinError('session-access-expired');
  }
  if (contract.agentResource !== undefined) {
    const payload = makeEffectSchema(
      agentContractPayload(contract.agentResource),
    );
    yield* Schema.decodeUnknownEffect(Schema.fromJsonString(payload))(
      command.payload,
      { onExcessProperty: 'error' },
    ).pipe(
      mapParseError({
        code:
          'aggregateName' in command
            ? 'aggregate-chain-command-invalid'
            : 'decode-command-payload-failed',
        prefix: 'Invalid scheduled command payload',
      }),
    );
  }
});
