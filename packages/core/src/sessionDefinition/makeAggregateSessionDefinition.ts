import type { ITypeError } from '@zerospin/shapes';
import * as Schema from 'effect/Schema';
import * as SchemaAST from 'effect/SchemaAST';
import { mapValues } from 'es-toolkit';

import { assertClaimsRequirements } from '../aggregateActor/make/constructAggregateActorRelease/assertClaimsRequirements/assertClaimsRequirements.ts';
import { aggregateSessionClaims } from '../aggregateSession/sessionIdentityBindings.ts';
import type { IAggregateSessionDefinition } from '../aggregateSession/types.ts';
import { assertSameCoreInstance } from '../assertSameCoreInstance.ts';
import type { IAssertContractOperationsInModels } from '../contracts/assertOperationsUseModels.ts';
import { assertOrdinaryContracts } from '../contracts/externalContract.ts';
import { isAggregateContract } from '../contracts/make/constructContractRelease.ts';
import type { IInvalidReadProjectionNames } from '../contracts/readProjection.ts';
import type {
  IAggregateContractRelease,
  IAggregateContracts,
  IUnscheduledGrants,
} from '../contracts/types.ts';
import {
  compileIdentityBindings,
  validateContractModels,
} from '../declaration/validateActorContracts.ts';
import { VersionSchema } from '../declaration/VersionSchema.ts';
import { IdentityShapeSchema } from '../identity/AuthenticationPolicySchema.ts';
import {
  protectedKeys,
  type IIdentityShape,
} from '../identity/makeIdentity.ts';
import type { IClaimsSchema } from '../identity/types.ts';
import { assertValidModels } from '../models/assertValidModels.ts';
import { Model } from '../models/defineModel.ts';
import { isModel } from '../models/make/makeModel.ts';
import type {
  IAnyModels,
  IAssertValidModels,
  IModel,
} from '../models/types.ts';
import type { ISystem } from '../system/types.ts';

const CanonicalModelSchema = Schema.declare((input: unknown): input is IModel =>
  isModel(input),
);

const ContractSchema = Schema.declare(
  (input: unknown): input is IAggregateContractRelease =>
    isAggregateContract(input),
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

const AggregateSessionPropsSchema = Schema.Struct({
  claimsSchema: ClaimsSchema,
  aggregateName: Schema.String,
  aggregateVersion: VersionSchema,
  actorName: Schema.String,
  actorVersion: VersionSchema,
  sessionName: Schema.String,
  contracts: Schema.Record(Schema.String, ContractSchema),
  models: ModelsRecordSchema,
});

/** Validate authored aggregate composition without acquiring a session lifetime. */
type IAggregateSessionDefinitionProps = {
  systemName: string;
  sessionName: string;
  actorName: string;
  actorVersion: number;
  identity: IIdentityShape;
  claimsSchema?: IClaimsSchema;
  models: IAnyModels;
  aggregateName: string;
  aggregateVersion: number;
  contracts: IAggregateContracts;
};

type ICheckedSession<
  S extends ISystem,
  P extends IAggregateSessionDefinitionProps,
> = P['aggregateName'] extends keyof S['aggregates']
  ? P['aggregateVersion'] extends keyof S['aggregates'][P['aggregateName']]['releases']
    ? ICheckedActor<
        S,
        P,
        S['aggregates'][P['aggregateName']]['releases'][P['aggregateVersion']]['actors']
      >
    : never
  : never;

type ICheckedBindings<Selected, Bound> = {
  [K in keyof Selected]: K extends keyof Bound ? Bound[K] : never;
};

type ICheckedActor<
  S extends ISystem,
  P extends IAggregateSessionDefinitionProps,
  Actors,
> = P['actorName'] extends keyof Actors
  ? string extends keyof Actors
    ? { systemName: S['name'] }
    : Actors[P['actorName']] extends {
          version: infer Version;
          session: { exposedModels: infer Models };
          authentication: { identity: infer Identity };
          contracts: infer Contracts;
        }
      ? {
          systemName: S['name'];
          actorVersion: Version;
          identity: Identity;
          models: ICheckedBindings<P['models'], Models>;
          contracts: ICheckedBindings<P['contracts'], Contracts>;
        }
      : never
  : never;

export function makeAggregateSessionDefinition<SYSTEM extends ISystem>() {
  function defineSession<const P extends IAggregateSessionDefinitionProps>(
    props: P &
      ICheckedSession<SYSTEM, NoInfer<P>> & {
        http?: never;
        authentication?: never;
        authorize?: never;
        guards?: never;
        initialize?: never;
        session?: never;
        selections?: never;
        models: IAssertValidModels<NoInfer<P['models']>, true>;
        contracts: IUnscheduledGrants<P['contracts']> & {
          [K in keyof P['contracts'] &
            string]: K extends P['contracts'][K]['commandName']
            ? IInvalidReadProjectionNames<
                P['contracts'][K]['models'],
                P['models']
              > extends never
              ? IAssertContractOperationsInModels<
                  P['contracts'][K],
                  P['models']
                >
              : never
            : ITypeError<'Contract keys must match commandName'>;
        };
      },
  ): IAggregateSessionDefinition<
    P['systemName'],
    P['aggregateName'],
    P['sessionName'],
    P['contracts'],
    P['models'],
    P['aggregateVersion'],
    'claimsSchema' extends keyof P
      ?
          | Extract<P['claimsSchema'], IClaimsSchema>
          | (undefined extends P['claimsSchema']
              ? ReturnType<typeof aggregateSessionClaims<P['identity']>>
              : never)
      : ReturnType<typeof aggregateSessionClaims<P['identity']>>
  > & {
    readonly identity: P['identity'];
    readonly actorName: P['actorName'];
    readonly actorVersion: P['actorVersion'];
  };
  function defineSession(props: IAggregateSessionDefinitionProps): unknown {
    const {
      claimsSchema: customClaimsSchema,
      sessionName,
      actorName,
      actorVersion,
      models,
      systemName,
      aggregateName,
      aggregateVersion,
      contracts,
    } = props;
    for (const field of [
      'authentication',
      'authorize',
      'guards',
      'initialize',
      'session',
      'selections',
    ]) {
      if (Object.hasOwn(props, field)) {
        throw new Error(
          `Session definitions cannot contain Actor policy ${field}`,
        );
      }
    }
    for (const model of Object.values(models)) {
      assertSameCoreInstance({ value: model, expected: Model, kind: 'Model' });
    }
    for (const contract of Object.values(contracts ?? {})) {
      Schema.decodeUnknownSync(Schema.declare(isAggregateContract))(contract);
    }
    assertValidModels({
      models,
      context: 'makeAggregateSessionDefinition',
      projected: true,
    });
    if (
      aggregateName === undefined ||
      aggregateVersion === undefined ||
      contracts === undefined
    ) {
      throw new Error(
        'Aggregate sessions require aggregateName, aggregateVersion, and contracts',
      );
    }
    if (actorName === 'system') {
      throw new Error('System Actor cannot open a Session');
    }
    const identity = Schema.decodeUnknownSync(IdentityShapeSchema)(
      props.identity,
    );
    const bindings = compileIdentityBindings({
      actorName,
      contracts,
      identity,
    });
    const hasIdentity = Object.values(contracts).some(
      contract => protectedKeys(contract.payload).length > 0,
    );
    if (hasIdentity && customClaimsSchema !== undefined) {
      throw new Error(
        'Protected commands use the authenticated Actor identity',
      );
    }
    const claimsSchema =
      customClaimsSchema ?? aggregateSessionClaims(identity, bindings);
    const decodedProps = Schema.decodeUnknownSync(AggregateSessionPropsSchema)(
      {
        sessionName,
        actorName,
        actorVersion,
        models,
        claimsSchema,
        aggregateName,
        aggregateVersion,
        contracts,
      },
      { onExcessProperty: 'error' },
    );
    assertOrdinaryContracts(
      decodedProps.contracts,
      `Aggregate session ${sessionName}`,
    );
    mapValues(decodedProps.contracts, (contract, name) => {
      // An identity Actor owns its private claims schema. Composition checks
      // the grant there, and staging decodes the authenticated policy claims.
      if (customClaimsSchema && contract.claims !== undefined) {
        assertClaimsRequirements(claimsSchema, contract.claims);
      }
      if (name !== contract.commandName) {
        throw new Error(
          `Contract key ${name} must match ${contract.commandName}`,
        );
      }
      validateContractModels({
        entry: contract,
        models,
        context: `Aggregate session ${sessionName}`,
      });
    });
    const field = claimsSchema.fields.aggregateId;
    const ast = field === undefined ? undefined : SchemaAST.toType(field.ast);
    if (
      ast === undefined ||
      ast.context?.isOptional ||
      (ast._tag !== 'String' &&
        !(ast._tag === 'Literal' && typeof ast.literal === 'string'))
    ) {
      throw new Error(
        'Aggregate session identity must contain a required string aggregateId',
      );
    }
    const { claimsSchema: _, ...definition } = decodedProps;
    return Object.freeze({
      ...definition,
      identity: Object.freeze(identity),
      aggregateName,
      aggregateVersion,
      actorName,
      actorVersion,
      sessionName,
      systemName,
      claimsSchema,
      contracts: Object.freeze({ ...contracts }),
      models: Object.freeze({ ...models }),
      modelNames: Object.freeze(Object.keys(models)),
    });
  }
  return defineSession;
}
