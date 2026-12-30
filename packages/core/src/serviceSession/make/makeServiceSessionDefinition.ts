import { makeShapeCodecs } from '@zerospin/shapes';
import * as Schema from 'effect/Schema';
import { mapValues } from 'es-toolkit';

import { assertSameCoreInstance } from '../../assertSameCoreInstance.ts';
import type { IAssertContractOperationsInModels } from '../../contracts/assertOperationsUseModels.ts';
import { assertOrdinaryContracts } from '../../contracts/externalContract.ts';
import { isServiceContract } from '../../contracts/make/constructContractRelease.ts';
import type { IInvalidReadProjectionNames } from '../../contracts/readProjection.ts';
import type {
  IServiceContractRelease,
  IServiceContracts,
  IUnscheduledGrants,
} from '../../contracts/types.ts';
import {
  compileIdentityBindings,
  validateContractModels,
} from '../../declaration/validateActorContracts.ts';
import { VersionSchema } from '../../declaration/VersionSchema.ts';
import { IdentityShapeSchema } from '../../identity/AuthenticationPolicySchema.ts';
import { IdentityBindingsSchema } from '../../identity/IdentityBindingsSchema.ts';
import type { IIdentityShape } from '../../identity/makeIdentity.ts';
import { assertValidModels } from '../../models/assertValidModels.ts';
import { Model } from '../../models/defineModel.ts';
import { isModel } from '../../models/make/makeModel.ts';
import type { IAggregateSourceModels } from '../../models/selectionModels.ts';
import type {
  IAnyModels,
  IAssertValidModels,
  IModel,
} from '../../models/types.ts';
import { validateSessionSubscriptions } from '../../sessionDefinition/validateSessionSubscriptions.ts';
import type { IServiceSessionDefinition } from '../types.ts';
function serviceClaimsSchema<I extends IIdentityShape>(identity: I) {
  return Schema.Struct({
    identity: makeShapeCodecs(identity).portableCompleteCodec,
    identityBindings: IdentityBindingsSchema,
    expiresAt: Schema.optionalKey(Schema.Finite),
  });
}
const CanonicalModelSchema = Schema.declare((input: unknown): input is IModel =>
  isModel(input),
);
const ModelsRecordSchema = Schema.Record(Schema.String, CanonicalModelSchema);
export const ServiceSessionPropsSchema = Schema.Struct({
  identity: IdentityShapeSchema,
  systemName: Schema.String,
  actorName: Schema.String,
  actorVersion: VersionSchema,
  serviceName: Schema.String,
  serviceVersion: VersionSchema,
  sessionName: Schema.String,
  contracts: Schema.optionalKey(
    Schema.Record(
      Schema.String,
      Schema.declare((value: unknown): value is IServiceContractRelease =>
        isServiceContract(value),
      ),
    ),
  ),
  models: ModelsRecordSchema,
  aggregateModels: Schema.optionalKey(ModelsRecordSchema),
});
/**
 * Authored service session definition. No app, Provider, or runtime.
 * The constructor captures the complete system/service/actor identity.
 */
export function makeServiceSessionDefinition<
  const IDENTITY extends IIdentityShape,
  const SYSTEM_NAME extends string,
  const SERVICE_NAME extends string,
  const ACTOR_NAME extends string,
  const ACTOR_VERSION extends number,
  const SERVICE_VERSION extends number,
  const DEFINITION_NAME extends string,
  const MODELS extends IAnyModels,
  const CONTRACTS extends IServiceContracts = {},
  const AGGREGATE_MODELS extends IAnyModels = {},
>(props: {
  systemName: SYSTEM_NAME;
  identity: IDENTITY;
  actorName: ACTOR_NAME;
  actorVersion: ACTOR_VERSION;
  serviceName: SERVICE_NAME;
  serviceVersion: SERVICE_VERSION;
  sessionName: DEFINITION_NAME;
  claimsSchema?: never;
  contracts?: CONTRACTS &
    IUnscheduledGrants<NoInfer<CONTRACTS>> & {
      [K in keyof CONTRACTS & string]: K extends CONTRACTS[K]['commandName']
        ? IInvalidReadProjectionNames<
            CONTRACTS[K]['models'],
            MODELS & AGGREGATE_MODELS
          > extends never
          ? IAssertContractOperationsInModels<CONTRACTS[K], MODELS>
          : never
        : never;
    };
  aggregateModels?: AGGREGATE_MODELS &
    IAssertValidModels<NoInfer<AGGREGATE_MODELS>, true>;
  models: MODELS &
    IAssertValidModels<NoInfer<MODELS>, true> & {
      [K in keyof MODELS]: MODELS[K];
    };
}): Readonly<
  Omit<
    IServiceSessionDefinition<
      SYSTEM_NAME,
      SERVICE_NAME,
      DEFINITION_NAME,
      MODELS & IAggregateSourceModels<AGGREGATE_MODELS>,
      SERVICE_VERSION,
      ReturnType<typeof serviceClaimsSchema<IDENTITY>>
    >,
    'contracts' | 'actorName' | 'actorVersion' | 'identity' | 'aggregateModels'
  > & {
    identity: IDENTITY;
    aggregateModels: Readonly<AGGREGATE_MODELS>;
    actorName: ACTOR_NAME;
    actorVersion: ACTOR_VERSION;
    contracts: Readonly<CONTRACTS>;
  }
>;
export function makeServiceSessionDefinition(props: unknown): unknown {
  if (typeof props === 'object' && props !== null) {
    for (const models of [
      'models' in props ? props.models : undefined,
      'aggregateModels' in props ? props.aggregateModels : undefined,
    ]) {
      if (typeof models !== 'object' || models === null) continue;
      mapValues(models, value =>
        assertSameCoreInstance({ value, expected: Model, kind: 'Model' }),
      );
    }
  }
  const decodedProps = Schema.decodeUnknownSync(ServiceSessionPropsSchema, {
    onExcessProperty: 'error',
  })(props);
  const {
    systemName,
    actorName,
    actorVersion,
    serviceName,
    serviceVersion,
    sessionName,
    contracts = {},
    models: authoredModels,
    aggregateModels = {},
  } = decodedProps;
  if (actorName === 'system') {
    throw new Error('System is reserved for trusted command provenance');
  }
  const identityBindings = compileIdentityBindings({
    actorName,
    contracts,
    identity: decodedProps.identity,
  });
  assertOrdinaryContracts(contracts, `Service session ${sessionName}`);
  validateSessionSubscriptions({
    owned: authoredModels,
    selected: aggregateModels,
    contracts,
  });
  const models = Object.freeze({ ...authoredModels, ...aggregateModels });
  mapValues(contracts, (contract, name) => {
    if (name !== contract.commandName) {
      throw new Error(
        `Contract key ${name} must match ${contract.commandName}`,
      );
    }
    validateContractModels({
      entry: contract,
      models,
      context: `Service session ${sessionName}.${name}`,
    });
  });
  const modelNames = Object.keys(models);
  assertValidModels({
    models,
    aggregateModels,
    context: 'makeServiceSessionDefinition',
    projected: true,
  });
  return Object.freeze({
    kind: 'service',
    identity: Object.freeze(decodedProps.identity),
    identityBindings,
    systemName,
    actorName,
    actorVersion,
    claimsSchema: serviceClaimsSchema(decodedProps.identity),
    serviceName,
    serviceVersion,
    sessionName,
    contracts: Object.freeze({ ...contracts }),
    models,
    aggregateModels: Object.freeze(aggregateModels),
    modelNames: Object.freeze(modelNames),
  });
}
