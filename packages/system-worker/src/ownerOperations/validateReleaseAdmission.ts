import {
  isAuthenticatedActorCommand,
  resolveActorAdmission,
} from '@zerospin/core/actor/resolveActorAdmission';
import type { IAnyAggregateRelease } from '@zerospin/core/aggregate/types';
import {
  AggregateInitializationInputSchema,
  AggregateNodePushSchema,
  DirectAggregateCommandSchema,
  DirectServiceCommandSchema,
  EncodedAgentAggregateCommandSchema,
  EncodedAgentServiceCommandSchema,
  RecordedAggregateAdmissionSchema,
  RecordedServiceAdmissionSchema,
  ScheduledActorAggregateAdmissionSchema,
  ScheduledActorServiceAdmissionSchema,
  ServiceInitializationInputSchema,
  ServiceNodePushSchema,
} from '@zerospin/core/contracts/CommandSchema';
import { executionContracts } from '@zerospin/core/declaration/executionContracts';
import { validateIdentityPayload } from '@zerospin/core/identity/validateIdentityPayload';
import { isPrivateSubscriptionCommandName } from '@zerospin/core/models/selectionInput';
import type { IAnyServiceRelease } from '@zerospin/core/service/types';
import { getDeclaredOwnerRelease } from '@zerospin/core/system/getReleaseDependencies';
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
  getCurrentAcceptedSystemSpec,
} from '../getSystemSpec/getSystemSpec.js';
import { validateActorIdentity } from '../projection/actorProjection.js';
import { getInstanceSystemId } from '../workerConfiguration/getInstanceSystemId.js';
import { readAuthoredWorkerConfig } from '../workerConfiguration/workerConfiguration.js';

import {
  matchesAgentInvocation,
  resolveAdmissionGrant,
} from './admissionGrant.js';
import { getEmittingSystemSpec } from './getEmittingSystemSpec.js';
import { validateSubmittedPayload } from './validateSubmittedPayload.js';
import './ownerReleaseWorkerBindings.js';

export const AggregateAdmissionInputSchema = Schema.Union([
  ...DirectAggregateCommandSchema.members,
  AggregateInitializationInputSchema,
  RecordedAggregateAdmissionSchema,
  ScheduledActorAggregateAdmissionSchema,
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
  ServiceInitializationInputSchema,
  RecordedServiceAdmissionSchema,
  ScheduledActorServiceAdmissionSchema,
  EncodedAgentServiceCommandSchema.mapFields(
    ({ id: _id, ...fields }) => fields,
  ),
  Schema.Struct({
    ...ServiceNodePushSchema.fields,
    origin: Schema.Literal('session'),
  }),
]);

const validateScheduledActorAdmission = Effect.fn(
  'validateScheduledActorAdmission',
)(function* (
  command:
    | typeof ScheduledActorAggregateAdmissionSchema.Type
    | typeof ScheduledActorServiceAdmissionSchema.Type,
  release: IAnyAggregateRelease | IAnyServiceRelease | undefined,
) {
  const { actorName, actorVersion, identity } = command.schedule;
  const actor = release?.actors[actorName];
  if (
    actor?.version !== actorVersion ||
    actor.scheduledContracts?.[command.commandName]?.version !==
      command.contractVersion
  ) {
    return yield* makeZerospinError('command-admission-grant-invalid');
  }
  yield* validateActorIdentity({ actor, identity });
});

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
  if (command.origin === 'scheduled' && 'schedule' in command) {
    yield* validateScheduledActorAdmission(command, release);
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
  if (release && isPrivateSubscriptionCommandName(command.commandName)) {
    return yield* makeZerospinError('command-admission-grant-invalid');
  }
  if (!matchesAgentInvocation(command, contract.agentResource)) {
    return yield* makeZerospinError('command-admission-grant-invalid');
  }
  if (
    (command.origin === 'direct' || command.origin === 'operation') &&
    release?.contracts[command.commandName] !== contract
  ) {
    return yield* makeZerospinError('command-admission-grant-invalid');
  }
  yield* validateSubmittedPayload(contract, command.payload);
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
  if (command.origin === 'scheduled' && 'schedule' in command) {
    yield* validateScheduledActorAdmission(command, release);
  }
  const contract = release && executionContracts(release)[command.commandName];
  if (contract?.continues !== undefined) {
    return yield* makeZerospinError('command-admission-grant-invalid');
  }
  if (!matchesAgentInvocation(command, contract?.agentResource)) {
    return yield* makeZerospinError('command-admission-grant-invalid');
  }
  // Selection commands can only originate from a verified subscription.
  if (release && isPrivateSubscriptionCommandName(command.commandName)) {
    return yield* makeZerospinError('command-admission-grant-invalid');
  }
  if (
    (command.origin === 'direct' || command.origin === 'operation') &&
    release?.contracts[command.commandName] !== contract
  ) {
    return yield* makeZerospinError('command-admission-grant-invalid');
  }
  yield* checkAdmission({ command, contract });
});

/** Ask the addressed release before starting a root Chain transaction. */
export const validateReleaseAdmission = Effect.fn('validateReleaseAdmission')(
  function* (
    command:
      | typeof AggregateAdmissionInputSchema.Type
      | typeof ServiceAdmissionInputSchema.Type,
  ) {
    const aggregate = 'aggregateName' in command;
    const release = aggregate
      ? {
          aggregateName: command.aggregateName,
          aggregateVersion: command.aggregateVersion,
        }
      : {
          serviceName: command.serviceName,
          serviceVersion: command.serviceVersion,
        };
    const application =
      command.origin === 'direct' ||
      command.origin === 'session' ||
      command.origin === 'initialization';
    const hostedApplication =
      application &&
      (env.ZEROSPIN_HOSTED_DEPLOYMENT_KEY ||
        env.ZEROSPIN_HOSTED_INSTANCE_ROUTING ||
        env.ZEROSPIN_HOSTED_SERVICE_DISPATCH);
    const executable = findExecutableOwnerSpec({
      release,
      aggregateId: aggregate ? command.aggregateId : undefined,
    }).pipe(
      Effect.filterOrFail(
        (spec): spec is ISystemSpec => spec !== null,
        () => makeZerospinError('system-spec-not-accepted'),
      ),
    );
    let registered: ISystemSpec;
    if (command.origin === 'scheduled' && 'schedule' in command) {
      registered = yield* getCurrentAcceptedSystemSpec();
    } else if (command.origin === 'scheduled' && 'agentName' in command) {
      // The Chain rechecks this Agent's active producer inside the append transaction.
      registered = yield* getAcceptedAgentSpec({
        ...release,
        agentName: command.agentName,
        agentVersion: command.agentVersion,
      });
    } else if (hostedApplication) {
      registered = yield* executable;
    } else {
      registered = yield* getEmittingSystemSpec(release);
    }
    // Validate the exact grant before a local readiness lookup can initialize an instance.
    yield* resolveAdmissionGrant({ command, systemSpec: registered });
    if (
      application &&
      !hostedApplication &&
      Object.keys(
        getDeclaredOwnerRelease(registered, release).declared.subscriptions ??
          {},
      ).length
    ) {
      yield* executable;
    }
    const hosted = env.ZEROSPIN_HOSTED_INSTANCE_ROUTING;
    const worker = hosted ?? env[getOwnerReleaseBindingName(release)];
    const serviceWorker = env.ZEROSPIN_HOSTED_SERVICE_DISPATCH ?? worker;
    const validate = aggregate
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
      const namespace = aggregate
        ? env.AGGREGATE_VERSION_REPO
        : env.SERVICE_VERSION_REPO;
      if (local === undefined || namespace === undefined) {
        return yield* makeZerospinError(
          'command-admission-release-unavailable',
        );
      }
      if (aggregate) {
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
