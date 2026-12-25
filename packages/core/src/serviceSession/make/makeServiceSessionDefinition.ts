import { makeShapeCodecs } from '@zerospin/shapes';
import * as Schema from 'effect/Schema';
import { mapValues } from 'es-toolkit';

import { assertClaimsRequirements } from '../../aggregateActor/make/constructAggregateActorRelease/assertClaimsRequirements/assertClaimsRequirements.ts';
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
import type { IClaimsSchema } from '../../identity/types.ts';
import { assertValidModels } from '../../models/assertValidModels.ts';
import { Model } from '../../models/defineModel.ts';
import { isModel } from '../../models/make/makeModel.ts';
import type {
  IAnyModels,
  IAssertValidModels,
  IModel,
} from '../../models/types.ts';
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
const ClaimsSchema = Schema.declare(
  (
    input: unknown,
  ): input is Schema.Struct<
    Readonly<Record<string, Schema.Codec<unknown, unknown>>>
  > =>
    Schema.isSchema(input) && 'fields' in input && input.ast._tag === 'Objects',
);
export const ServiceSessionPropsSchema = Schema.Struct({
  identity: IdentityShapeSchema,
  systemName: Schema.String,
  actorName: Schema.String,
  actorVersion: VersionSchema,
  claimsSchema: Schema.optionalKey(ClaimsSchema),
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
  const CLAIMS extends IClaimsSchema = ReturnType<
    typeof serviceClaimsSchema<IDENTITY>
  >,
  const CONTRACTS extends IServiceContracts = {},
>(
  props: {
    systemName: SYSTEM_NAME;
    identity: IDENTITY;
    actorName: ACTOR_NAME;
    actorVersion: ACTOR_VERSION;
    serviceName: SERVICE_NAME;
    serviceVersion: SERVICE_VERSION;
    sessionName: DEFINITION_NAME;
    claimsSchema?: CLAIMS;
    contracts?: CONTRACTS &
      IUnscheduledGrants<NoInfer<CONTRACTS>> & {
        [K in keyof CONTRACTS & string]: K extends CONTRACTS[K]['commandName']
          ? IInvalidReadProjectionNames<
              CONTRACTS[K]['models'],
              MODELS
            > extends never
            ? IAssertContractOperationsInModels<CONTRACTS[K], MODELS>
            : never
          : never;
      };
    models: MODELS &
      IAssertValidModels<NoInfer<MODELS>, true> & {
        [K in keyof MODELS]: MODELS[K];
      };
  } & (ReturnType<typeof serviceClaimsSchema<IDENTITY>> extends CLAIMS
    ? unknown
    : { claimsSchema: CLAIMS }),
): Readonly<
  Omit<
    IServiceSessionDefinition<
      SYSTEM_NAME,
      SERVICE_NAME,
      DEFINITION_NAME,
      MODELS,
      SERVICE_VERSION,
      CLAIMS
    >,
    'contracts' | 'actorName' | 'actorVersion' | 'identity'
  > & {
    identity: IDENTITY;
    actorName: ACTOR_NAME;
    actorVersion: ACTOR_VERSION;
    contracts: Readonly<CONTRACTS>;
  }
>;
export function makeServiceSessionDefinition(props: unknown): unknown {
  if (typeof props === 'object' && props !== null) {
    const models = 'models' in props ? props.models : undefined;
    if (typeof models === 'object' && models !== null) {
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
    claimsSchema = serviceClaimsSchema(decodedProps.identity),
    contracts = {},
    models: authoredModels,
  } = decodedProps;
  if (actorName === 'system') {
    throw new Error('System Actor cannot open a Session');
  }
  const identityBindings = compileIdentityBindings({
    actorName,
    contracts,
    identity: decodedProps.identity,
  });
  if (
    Object.keys(identityBindings).length &&
    decodedProps.claimsSchema !== undefined
  ) {
    throw new Error('Protected commands require the Session identity schema');
  }
  assertOrdinaryContracts(contracts, `Service session ${sessionName}`);
  mapValues(contracts, (contract, name) => {
    if (name !== contract.commandName) {
      throw new Error(
        `Contract key ${name} must match ${contract.commandName}`,
      );
    }
    if (decodedProps.claimsSchema && contract.claims !== undefined) {
      assertClaimsRequirements(claimsSchema, contract.claims);
    }
    validateContractModels({
      entry: contract,
      models: authoredModels,
      context: `Service session ${sessionName}.${name}`,
    });
  });
  const models = { ...authoredModels };
  const modelNames = Object.keys(models);
  assertValidModels({
    models,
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
    claimsSchema,
    serviceName,
    serviceVersion,
    sessionName,
    contracts: Object.freeze({ ...contracts }),
    models,
    modelNames,
  });
}
