import {
  isAuthenticatedActorCommand,
  resolveActorAdmission,
} from '@zerospin/core/actor/resolveActorAdmission';
import type { IAnyActorRelease } from '@zerospin/core/actor/types';
import {
  AggregateNodePushSchema,
  DirectAggregateCommandSchema,
  DirectServiceCommandSchema,
  EncodedAgentAggregateCommandSchema,
  EncodedAgentServiceCommandSchema,
  RecordedAggregateAdmissionSchema,
  RecordedServiceAdmissionSchema,
  ServiceNodePushSchema,
} from '@zerospin/core/contracts/CommandSchema';
import type { IContractRelease } from '@zerospin/core/contracts/types';
import { executionContracts } from '@zerospin/core/declaration/assembleOwnerContracts';
import { validateIdentityPayload } from '@zerospin/core/identity/validateIdentityPayload';
import { isSelectionCommand } from '@zerospin/core/models/selectionInput';
import { getOwnerReleaseBindingName } from '@zerospin/core/system/ownerReleaseDeployment';
import type { ISystem, ISystemSpec } from '@zerospin/core/system/types';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import {
  ensureZerospinError,
  makeZerospinError,
  mapParseError,
} from '@zerospin/error';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { checkAdmission } from '../checkAdmission.js';
import {
  findExecutableOwnerSpec,
  getAcceptedAgentSpec,
} from '../getSystemSpec/getSystemSpec.js';
import { getInstanceSystemId } from '../workerConfiguration/getInstanceSystemId.js';
import { readAuthoredWorkerConfig } from '../workerConfiguration/workerConfiguration.js';

import {
  matchesAgentInvocation,
  resolveAdmissionGrant,
} from './admissionGrant.js';
import { getEmittingSystemSpec } from './getEmittingSystemSpec.js';
import { recordedAuthority, type IRecordedInput } from './recordedAuthority.js';
import { validateSubmittedPayload } from './validateSubmittedPayload.js';
import './ownerReleaseWorkerBindings.js';

export const AggregateAdmissionInputSchema = Schema.Union([
  ...DirectAggregateCommandSchema.members,
  RecordedAggregateAdmissionSchema,
  EncodedAgentAggregateCommandSchema.mapFields(
    ({ id: _id, ...fields }) => fields,
  ),
  Schema.Struct({
    ...AggregateNodePushSchema.fields,
    origin: Schema.Literal('session'),
  }),
]);
export const ServiceAdmissionInputSchema = Schema.Union([
  ...DirectServiceCommandSchema.members,
  RecordedServiceAdmissionSchema,
  EncodedAgentServiceCommandSchema.mapFields(
    ({ id: _id, ...fields }) => fields,
  ),
  Schema.Struct({
    ...ServiceNodePushSchema.fields,
    origin: Schema.Literal('session'),
  }),
]);

function matchesSystemGrant(
  actor: IAnyActorRelease<'aggregate' | 'service'> | undefined,
  command: { actorName: string; actorVersion: number; commandName: string },
  contract: IContractRelease | undefined,
) {
  return (
    command.actorName === 'system' &&
    actor?.name === 'system' &&
    actor.version === command.actorVersion &&
    contract !== undefined &&
    actor.contracts[command.commandName] === contract
  );
}

export const validateNativeAggregateAdmission = Effect.fn(
  'validateNativeAggregateAdmission',
)(function* (
  command: typeof AggregateAdmissionInputSchema.Type,
  system: ISystem,
) {
  const { aggregateName, aggregateVersion } = command;
  const release = system.aggregates[aggregateName]?.releases[aggregateVersion];
  if (release && isAuthenticatedActorCommand(command)) {
    const { actor, contract, claimsSchema } = yield* resolveActorAdmission({
      release,
      command,
    });
    const payload = yield* validateSubmittedPayload(contract, command.payload);
    const claims = yield* Schema.decodeUnknownEffect(claimsSchema)(
      command.claims,
      {
        onExcessProperty: 'error',
      },
    ).pipe(
      mapParseError({
        code: 'command-claims-unsupported',
        prefix: 'Invalid Actor admission claims',
      }),
    );
    if (
      command.origin === 'session' &&
      (!('aggregateId' in claims) || claims.aggregateId !== command.aggregateId)
    ) {
      return yield* makeZerospinError('aggregate-command-scope-mismatch');
    }
    yield* validateIdentityPayload({
      actor,
      contract,
      claims,
      payload,
      requireBindings: command.origin === 'session',
    });
    return;
  }
  const contract = release && executionContracts(release)[command.commandName];
  if (contract?.continues !== undefined) {
    return yield* makeZerospinError('command-admission-grant-invalid');
  }
  if (
    contract === undefined ||
    contract.version !== command.contractVersion ||
    contract.external !== undefined
  ) {
    return yield* makeZerospinError('aggregate-chain-command-invalid');
  }
  if (release && isSelectionCommand(command.commandName)) {
    return yield* makeZerospinError('command-admission-grant-invalid');
  }
  if (!matchesAgentInvocation(command, contract.agentResource)) {
    return yield* makeZerospinError('command-admission-grant-invalid');
  }
  yield* validateSubmittedPayload(contract, command.payload);
  if (
    command.kind === 'actor' &&
    !matchesSystemGrant(release?.actors.system, command, contract)
  ) {
    return yield* makeZerospinError('command-admission-grant-invalid');
  }
});

export const validateNativeServiceAdmission = Effect.fn(
  'validateNativeServiceAdmission',
)(function* (
  command: typeof ServiceAdmissionInputSchema.Type,
  system: ISystem,
) {
  const { serviceName, serviceVersion } = command;
  const release = system.services[serviceName]?.releases[serviceVersion];
  if (release && isAuthenticatedActorCommand(command)) {
    const { actor, contract, claimsSchema } = yield* resolveActorAdmission({
      release,
      command,
    });
    const payload = yield* checkAdmission({ command, contract });
    const claims = yield* Schema.decodeUnknownEffect(claimsSchema)(
      command.claims,
      {
        onExcessProperty: 'error',
      },
    ).pipe(
      mapParseError({
        code: 'service-command-claims-invalid',
        prefix: 'Invalid Actor admission claims',
      }),
    );
    yield* validateIdentityPayload({
      actor,
      contract,
      claims,
      payload,
      requireBindings: false,
    });
    return;
  }
  const contract = release && executionContracts(release)[command.commandName];
  if (contract?.continues !== undefined) {
    return yield* makeZerospinError('command-admission-grant-invalid');
  }
  if (!matchesAgentInvocation(command, contract?.agentResource)) {
    return yield* makeZerospinError('command-admission-grant-invalid');
  }
  // Selection commands can only originate from a verified subscription.
  if (release && isSelectionCommand(command.commandName)) {
    return yield* makeZerospinError('command-admission-grant-invalid');
  }
  yield* checkAdmission({ command, contract });
  if (
    command.kind === 'actor' &&
    !matchesSystemGrant(release?.actors.system, command, contract)
  ) {
    return yield* makeZerospinError('command-admission-grant-invalid');
  }
});

/** Ask the addressed release before starting a root Chain transaction. */
export const validateReleaseAdmission = Effect.fn('validateReleaseAdmission')(
  function* (
    input:
      | typeof AggregateAdmissionInputSchema.Type
      | typeof ServiceAdmissionInputSchema.Type
      | IRecordedInput,
  ) {
    const aggregate = 'aggregateName' in input;
    const release = aggregate
      ? {
          aggregateName: input.aggregateName,
          aggregateVersion: input.aggregateVersion,
        }
      : {
          serviceName: input.serviceName,
          serviceVersion: input.serviceVersion,
        };
    let registered: ISystemSpec;
    if ('kind' in input && input.kind === 'agent') {
      // The Chain rechecks this Agent's active producer inside the append transaction.
      registered = yield* getAcceptedAgentSpec({
        ...release,
        agentName: input.agentName,
        agentVersion: input.agentVersion,
      });
    } else if (
      (input.origin === 'system' ||
        input.origin === 'direct' ||
        input.origin === 'session') &&
      (env.ZEROSPIN_HOSTED_DEPLOYMENT_KEY ||
        env.ZEROSPIN_HOSTED_INSTANCE_ROUTING ||
        env.ZEROSPIN_HOSTED_SERVICE_DISPATCH)
    ) {
      // System commands carry no claims and therefore never reach the Session check.
      const spec = yield* findExecutableOwnerSpec({
        release,
        aggregateId: aggregate ? input.aggregateId : undefined,
      });
      if (spec === null) {
        return yield* makeZerospinError('system-spec-not-accepted');
      }
      registered = spec;
    } else {
      registered = yield* getEmittingSystemSpec(release);
    }
    const command =
      'kind' in input
        ? input
        : {
            ...input,
            ...(yield* recordedAuthority({ command: input, registered })),
          };
    const aggregateCommand = 'aggregateName' in command;
    const hosted = env.ZEROSPIN_HOSTED_INSTANCE_ROUTING;
    const worker = hosted ?? env[getOwnerReleaseBindingName(release)];
    const serviceWorker = env.ZEROSPIN_HOSTED_SERVICE_DISPATCH ?? worker;
    // Check the grant against the accepted SystemSpec before calling the owner Worker.
    yield* resolveAdmissionGrant({ command, systemSpec: registered });
    const validate = aggregateCommand
      ? worker &&
        (() =>
          worker.validateAggregateAdmission(getInstanceSystemId(), command))
      : serviceWorker &&
        (() =>
          serviceWorker.validateServiceAdmission(
            getInstanceSystemId(),
            command,
          ));
    if (validate === undefined) {
      const local = readAuthoredWorkerConfig();
      const namespace = aggregateCommand
        ? env.AGGREGATE_VERSION_REPO
        : env.SERVICE_VERSION_REPO;
      if (local === undefined || namespace === undefined) {
        return yield* makeZerospinError(
          'command-admission-release-unavailable',
        );
      }
      if (aggregateCommand) {
        yield* validateNativeAggregateAdmission(command, local.system);
      } else {
        yield* validateNativeServiceAdmission(command, local.system);
      }
      return registered;
    }
    const result = yield* Effect.tryPromise({
      try: validate,
      catch: error =>
        ensureZerospinError({
          code: 'command-admission-release-unavailable',
          error,
        }),
    }).pipe(
      Effect.timeoutOrElse({
        duration: '30 seconds',
        orElse: () =>
          Effect.fail(
            makeZerospinError({
              code: 'command-admission-release-unavailable',
              message:
                'Owner release did not validate command admission in time',
            }),
          ),
      }),
    );
    const validated = yield* readRpcEnvelope(result);
    if (validated !== undefined) {
      return yield* makeZerospinError('command-admission-release-unavailable');
    }
    return registered;
  },
);
