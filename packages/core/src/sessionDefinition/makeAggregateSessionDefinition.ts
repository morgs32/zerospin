import type { ITypeError } from '@zerospin/shapes';
import * as Schema from 'effect/Schema';
import { mapValues } from 'es-toolkit';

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
import type { IIdentityShape } from '../identity/makeIdentity.ts';
import { assertValidModels } from '../models/assertValidModels.ts';
import { Model } from '../models/defineModel.ts';
import { isModel } from '../models/make/makeModel.ts';
import type { IServiceSourceModels } from '../models/selectionModels.ts';
import type {
  IAnyModels,
  IAssertValidModels,
  IModel,
} from '../models/types.ts';
import type { ISystem } from '../system/types.ts';

import { validateSessionSubscriptions } from './validateSessionSubscriptions.ts';

const CanonicalModelSchema = Schema.declare((input: unknown): input is IModel =>
  isModel(input),
);

const ContractSchema = Schema.declare(
  (input: unknown): input is IAggregateContractRelease =>
    isAggregateContract(input),
);

const ModelsRecordSchema = Schema.Record(Schema.String, CanonicalModelSchema);

const AggregateSessionPropsSchema = Schema.Struct({
  aggregateName: Schema.String,
  aggregateVersion: VersionSchema,
  actorName: Schema.String,
  actorVersion: VersionSchema,
  sessionName: Schema.String,
  contracts: Schema.Record(Schema.String, ContractSchema),
  models: ModelsRecordSchema,
  serviceModels: ModelsRecordSchema,
});

/** Validate authored aggregate composition without acquiring a session lifetime. */
type IAggregateSessionDefinitionProps = {
  systemName: string;
  sessionName: string;
  actorName: string;
  actorVersion: number;
  identity: IIdentityShape;
  claimsSchema?: never;
  models: IAnyModels;
  serviceModels?: IAnyModels;
  aggregateName: string;
  aggregateVersion: number;
  contracts: IAggregateContracts;
};

type ISessionModels<P extends IAggregateSessionDefinitionProps> = P extends {
  serviceModels: infer S extends IAnyModels;
}
  ? P['models'] & IServiceSourceModels<S>
  : P['models'];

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
          session: object;
          exposedModels: infer Models;
          authentication: { identity: infer Identity };
          contracts: infer Contracts;
        }
      ? {
          systemName: S['name'];
          actorVersion: Version;
          identity: Identity;
          models: ICheckedBindings<P['models'], Models>;
          serviceModels?: ICheckedBindings<P['serviceModels'], Models>;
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
        serviceModels?: IAssertValidModels<
          NoInfer<NonNullable<P['serviceModels']>>,
          true
        >;
        contracts: IUnscheduledGrants<P['contracts']> & {
          [K in keyof P['contracts'] &
            string]: K extends P['contracts'][K]['commandName']
            ? IInvalidReadProjectionNames<
                P['contracts'][K]['models'],
                ISessionModels<P>
              > extends never
              ? IAssertContractOperationsInModels<
                  P['contracts'][K],
                  P['models']
                >
              : never
            : ITypeError<'Contract keys must match commandName'>;
        };
      },
  ): Omit<
    IAggregateSessionDefinition<
      P['systemName'],
      P['aggregateName'],
      P['sessionName'],
      P['contracts'],
      ISessionModels<P>,
      P['aggregateVersion'],
      ReturnType<typeof aggregateSessionClaims<P['identity']>>,
      P['identity']
    >,
    'serviceModels'
  > & {
    readonly serviceModels: P extends {
      serviceModels: infer S extends IAnyModels;
    }
      ? S
      : {};
    readonly actorName: P['actorName'];
    readonly actorVersion: P['actorVersion'];
  };
  function defineSession(props: IAggregateSessionDefinitionProps): unknown {
    const {
      sessionName,
      actorName,
      actorVersion,
      models: owned,
      serviceModels = {},
      systemName,
      aggregateName,
      aggregateVersion,
      contracts,
    } = props;
    for (const field of [
      'claimsSchema',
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
      throw new Error('System is reserved for trusted command provenance');
    }
    const identity = Schema.decodeUnknownSync(IdentityShapeSchema)(
      props.identity,
    );
    for (const declarations of [owned, serviceModels]) {
      if (typeof declarations !== 'object' || declarations === null) continue;
      mapValues(declarations, value =>
        assertSameCoreInstance({ value, expected: Model, kind: 'Model' }),
      );
    }
    const decodedProps = Schema.decodeUnknownSync(AggregateSessionPropsSchema)(
      {
        sessionName,
        actorName,
        actorVersion,
        models: owned,
        serviceModels,
        aggregateName,
        aggregateVersion,
        contracts,
      },
      { onExcessProperty: 'error' },
    );
    validateSessionSubscriptions({
      owned: decodedProps.models,
      selected: decodedProps.serviceModels,
      contracts: decodedProps.contracts,
    });
    const models = Object.freeze({
      ...decodedProps.models,
      ...decodedProps.serviceModels,
    });
    assertValidModels({
      models,
      serviceModels: decodedProps.serviceModels,
      context: 'makeAggregateSessionDefinition',
      projected: true,
    });
    const bindings = compileIdentityBindings({
      actorName,
      contracts: decodedProps.contracts,
      identity,
    });
    assertOrdinaryContracts(
      decodedProps.contracts,
      `Aggregate session ${sessionName}`,
    );
    mapValues(decodedProps.contracts, (contract, name) => {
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
    return Object.freeze({
      identity: Object.freeze(identity),
      identityBindings: bindings,
      aggregateName,
      aggregateVersion,
      actorName,
      actorVersion,
      sessionName,
      systemName,
      claimsSchema: aggregateSessionClaims(identity, bindings),
      contracts: Object.freeze({ ...contracts }),
      models,
      serviceModels: Object.freeze(decodedProps.serviceModels),
      modelNames: Object.freeze(Object.keys(models)),
    });
  }
  return defineSession;
}
