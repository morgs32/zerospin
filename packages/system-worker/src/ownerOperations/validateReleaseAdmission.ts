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
import { directActorFacts } from '@zerospin/core/identity/actorClaimsSchema';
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

export const validateNativeAggregateAdmission = Effect.fn(
  'validateNativeAggregateAdmission',
)(function* (
  command: typeof AggregateAdmissionInputSchema.Type,
  system: ISystem,
) {
  const { aggregateName, aggregateVersion } = command;
  const release = system.aggregates[aggregateName]?.releases[aggregateVersion];
  const contract = release?.contracts[command.commandName];
  if (
    contract === undefined ||
    contract.version !== command.contractVersion ||
    contract.external !== undefined
  ) {
    return yield* makeZerospinError('aggregate-chain-command-invalid');
  }
  if (release && isSelectionCommand(release.models, command.commandName)) {
    return yield* makeZerospinError('command-admission-grant-invalid');
  }
  if (!matchesAgentInvocation(command, contract.agentResource)) {
    return yield* makeZerospinError('command-admission-grant-invalid');
  }
  const payload = yield* validateSubmittedPayload(contract, command.payload);
  if (command.kind === 'actor') {
    const actor = release?.actors[command.actorName];
    if (
      !actor ||
      actor.version !== command.actorVersion ||
      actor.contracts[command.commandName] !== contract ||
      (command.origin === 'session' && !actor.session)
    ) {
      return yield* makeZerospinError('command-admission-grant-invalid');
    }
    if (!('claims' in command)) {
      if (actor.name !== 'system') {
        return yield* makeZerospinError('command-admission-grant-invalid');
      }
      return;
    }
    if (!actor.authentication || !actor.claimsSchema) {
      return yield* makeZerospinError('command-admission-grant-invalid');
    }
    const schema =
      command.origin === 'direct'
        ? directActorFacts(actor.authentication)
        : actor.claimsSchema;
    const claims = yield* Schema.decodeUnknownEffect(schema)(command.claims, {
      onExcessProperty: 'error',
    }).pipe(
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
  const contract = release?.contracts[command.commandName];
  if (!matchesAgentInvocation(command, contract?.agentResource)) {
    return yield* makeZerospinError('command-admission-grant-invalid');
  }
  // Selection commands can only originate from a verified subscription.
  if (release && isSelectionCommand(release.models, command.commandName)) {
    return yield* makeZerospinError('command-admission-grant-invalid');
  }
  const payload = yield* checkAdmission({ command, contract });
  if (command.kind === 'actor') {
    const actor = release?.actors[command.actorName];
    if (
      !actor ||
      actor.version !== command.actorVersion ||
      actor.contracts[command.commandName] !== contract ||
      !contract ||
      (command.origin === 'session' && !actor.session)
    ) {
      return yield* makeZerospinError('command-admission-grant-invalid');
    }
    if (!('claims' in command)) {
      if (actor.name !== 'system') {
        return yield* makeZerospinError('command-admission-grant-invalid');
      }
      return;
    }
    if (!actor.authentication || !actor.claimsSchema) {
      return yield* makeZerospinError('command-admission-grant-invalid');
    }
    const schema =
      command.origin === 'direct'
        ? directActorFacts(actor.authentication)
        : actor.claimsSchema;
    const claims = yield* Schema.decodeUnknownEffect(schema)(command.claims, {
      onExcessProperty: 'error',
    }).pipe(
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
  }
});

type IRecordedInput =
  | Omit<
      typeof RecordedAggregateAdmissionSchema.Type,
      'kind' | 'actorName' | 'actorVersion'
    >
  | Omit<
      typeof RecordedServiceAdmissionSchema.Type,
      'kind' | 'actorName' | 'actorVersion'
    >;

/** Only the addressed release selects the System Actor version for a recorded operation. */
export const recordedAuthority = Effect.fn('recordedAuthority')(
  function* (props: { command: IRecordedInput; registered: ISystemSpec }) {
    const { command, registered } = props;
    const release =
      'aggregateName' in command
        ? registered.aggregates[command.aggregateName]?.releases[
            command.aggregateVersion
          ]
        : registered.services[command.serviceName]?.releases[
            command.serviceVersion
          ];
    const actorVersion = release?.actors.system;
    if (actorVersion === undefined) {
      return yield* makeZerospinError('command-admission-grant-invalid');
    }
    return {
      kind: 'actor' as const,
      actorName: 'system' as const,
      actorVersion,
    };
  },
);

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
    yield* readRpcEnvelope(result);
    return registered;
  },
);
