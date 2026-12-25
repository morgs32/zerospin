import {
  agentContractPayload,
  type IAgentResource,
} from '@zerospin/core/contracts/agentContract';
import type {
  IAggregateCommand,
  ICommandAdmissionInput,
  IServiceCommand,
} from '@zerospin/core/contracts/types';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import { makeEffectSchema } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

type IAdmission = ICommandAdmissionInput<IAggregateCommand | IServiceCommand>;

export function matchesAgentInvocation(
  command: IAdmission,
  resource: IAgentResource | undefined,
) {
  if (command.kind === 'agent') {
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
    const versionInInventory = release?.contracts[command.commandName];
    const contract =
      versionInInventory === undefined
        ? undefined
        : owner?.contractVersions[command.commandName]?.[versionInInventory];
    if (
      owner === undefined ||
      release === undefined ||
      contract === undefined
    ) {
      return yield* makeZerospinError('command-admission-contract-unavailable');
    }
    let grant;
    if (command.kind === 'actor') {
      const actorVersion = release.actors[command.actorName];
      if (
        command.actorName !== 'system' &&
        actorVersion === command.actorVersion
      ) {
        grant =
          owner.actorVersions[command.actorName]?.[actorVersion]?.contracts[
            command.commandName
          ];
      }
    } else if (command.kind === 'agent') {
      const agent =
        owner.agentVersions[command.agentName]?.[command.agentVersion];
      const installed = aggregate
        ? systemSpec.aggregateAgents[command.aggregateName]?.[command.agentName]
        : systemSpec.serviceAgents[command.serviceName]?.[command.agentName];
      if (
        installed?.agentVersion === command.agentVersion &&
        agent?.ownerReleaseVersion === version
      ) {
        grant = agent.commandSchedules[command.commandName]?.contractVersion;
      }
    } else {
      const systemVersion = release.actors.system;
      if (systemVersion !== undefined) {
        grant =
          owner.actorVersions.system?.[systemVersion]?.contracts[
            command.commandName
          ];
      }
    }
    if (
      grant !== command.contractVersion ||
      contract.version !== command.contractVersion ||
      !matchesAgentInvocation(command, contract.agentResource) ||
      contract.external !== undefined ||
      (command.kind !== 'actor' && contract.claimsJsonSchema !== null)
    ) {
      return yield* makeZerospinError('command-admission-grant-invalid');
    }
    return contract;
  },
);

/** Recheck the grant inside admission, including the fixed Agent payload before advancing its producer. */
export const checkAdmissionGrant = Effect.fn('checkAdmissionGrant')(function* (
  props: IAdmissionGrantRequest,
) {
  const { command } = props;
  const contract = yield* resolveAdmissionGrant(props);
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
