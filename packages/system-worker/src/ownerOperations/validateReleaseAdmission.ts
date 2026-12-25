import {
  AggregateNodePushSchema,
  DirectSystemAggregateCommandSchema,
  DirectSystemServiceCommandSchema,
  EncodedAgentAggregateCommandSchema,
  EncodedAgentServiceCommandSchema,
  ServiceNodePushSchema,
} from '@zerospin/core/contracts/CommandSchema';
import { prepareContractClaims } from '@zerospin/core/contracts/prepare/prepareContractClaims';
import { validateIdentityPayload } from '@zerospin/core/identity/validateIdentityPayload';
import { getOwnerReleaseBindingName } from '@zerospin/core/system/ownerReleaseDeployment';
import type { ISystem } from '@zerospin/core/system/types';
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
import { getAcceptedAgentSpec } from '../getSystemSpec/getSystemSpec.js';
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
  DirectSystemAggregateCommandSchema,
  EncodedAgentAggregateCommandSchema.mapFields(
    ({ id: _id, ...fields }) => fields,
  ),
  AggregateNodePushSchema,
]);
export const ServiceAdmissionInputSchema = Schema.Union([
  DirectSystemServiceCommandSchema,
  EncodedAgentServiceCommandSchema.mapFields(
    ({ id: _id, ...fields }) => fields,
  ),
  ServiceNodePushSchema,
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
    contract.external !== undefined ||
    (command.kind !== 'actor' && contract.claims !== undefined)
  ) {
    return yield* makeZerospinError('aggregate-chain-command-invalid');
  }
  if (!matchesAgentInvocation(command, contract.agentResource)) {
    return yield* makeZerospinError('command-admission-grant-invalid');
  }
  const payload = yield* validateSubmittedPayload(contract, command.payload);
  if (command.kind === 'actor') {
    const actor = release?.actors[command.actorName];
    if (
      actor?.version !== command.actorVersion ||
      !actor.claimsSchema ||
      !actor.session
    ) {
      return yield* makeZerospinError('aggregate-chain-command-invalid');
    }
    const claims = yield* Schema.decodeUnknownEffect(actor.claimsSchema)(
      command.claims,
      { onExcessProperty: 'error' },
    ).pipe(
      mapParseError({
        code: 'command-claims-unsupported',
        prefix: 'Invalid Actor admission claims',
      }),
    );
    if (claims.aggregateId !== command.aggregateId) {
      return yield* makeZerospinError('aggregate-command-scope-mismatch');
    }
    if (
      actor.contracts[command.commandName]?.version !== command.contractVersion
    ) {
      return yield* makeZerospinError('command-admission-grant-invalid');
    }
    yield* validateIdentityPayload({ actor, contract, claims, payload });
    yield* prepareContractClaims(contract, claims);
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
  if (command.kind !== 'actor' && contract?.claims !== undefined) {
    return yield* makeZerospinError('service-command-invalid');
  }
  yield* checkAdmission({ command, contract });
  if (command.kind === 'actor' && contract !== undefined) {
    const actor = release?.actors[command.actorName];
    if (
      actor?.version !== command.actorVersion ||
      !actor.claimsSchema ||
      !actor.session
    ) {
      return yield* makeZerospinError('admission-contract-not-found');
    }
    const claims = yield* Schema.decodeUnknownEffect(actor.claimsSchema)(
      command.claims,
      { onExcessProperty: 'error' },
    ).pipe(
      mapParseError({
        code: 'service-command-claims-invalid',
        prefix: 'Invalid Actor admission claims',
      }),
    );
    yield* prepareContractClaims(contract, claims);
  }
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
    // The Chain matched this Agent to its active producer before the lookup and
    // rechecks the same version in the append transaction after the owner RPC.
    const registered =
      command.kind === 'agent'
        ? yield* getAcceptedAgentSpec({
            ...release,
            agentName: command.agentName,
            agentVersion: command.agentVersion,
          })
        : yield* getEmittingSystemSpec(release);
    const hosted = env.ZEROSPIN_HOSTED_INSTANCE_ROUTING;
    const worker = hosted ?? env[getOwnerReleaseBindingName(release)];
    const serviceWorker = env.ZEROSPIN_HOSTED_SERVICE_DISPATCH ?? worker;
    // Check the grant against the accepted SystemSpec before calling the owner Worker.
    if (
      command.kind === 'agent' ||
      hosted ||
      (!aggregate && env.ZEROSPIN_HOSTED_SERVICE_DISPATCH)
    ) {
      yield* resolveAdmissionGrant({ command, systemSpec: registered });
    }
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
    yield* readRpcEnvelope(result);
    return registered;
  },
);
