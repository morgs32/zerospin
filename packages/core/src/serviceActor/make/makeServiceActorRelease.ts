import * as Schema from 'effect/Schema';
import { mapValues } from 'es-toolkit';

import { assertClaimsRequirements } from '../../aggregateActor/make/makeAggregateActorRelease/assertClaimsRequirements/assertClaimsRequirements.ts';
import '@zerospin/server-only';

import type { IValidActorContracts } from '../../aggregateActor/make/makeAggregateActorRelease/makeAggregateActorRelease.ts';
import { isServiceContract } from '../../contracts/make/constructContractRelease.ts';
import {
  OwnerGuardsSchema,
  type IAnyOwnerGuard,
  type IOwnerGuards,
} from '../../contracts/ownerGuards.ts';
import type { IServiceContracts } from '../../contracts/types.ts';
import { VersionSchema } from '../../declaration/VersionSchema.ts';
import {
  completeActorClaims,
  serviceActorClaimsSchema,
} from '../../identity/actorClaimsSchema.ts';
import { AuthenticationPolicySchema } from '../../identity/AuthenticationPolicySchema.ts';
import type {
  IClaimsSchema,
  IServiceActorClaimsSchema,
  IServiceAuthentication,
} from '../../identity/types.ts';
import { isModel } from '../../models/make/makeModelVersion.ts';
import {
  captureSelections,
  ProjectionSelection,
  QueryDbSchema,
  type IAnyQueryDbVersion,
  type ICapturedSelections,
  type IQuerySelections,
  type IValidQuerySelections,
} from '../../models/make/makeQueryDbVersion.ts';
import type { IAnyModels } from '../../models/types.ts';
import type {
  IAnyServiceActorRelease,
  IServiceActorAuthorization,
} from '../types.ts';
class ServiceActorRelease {
  readonly kind = 'service';
}
export const ServiceActorReleaseSchema = Schema.declare(
  (input: unknown): input is IAnyServiceActorRelease =>
    input instanceof ServiceActorRelease,
);
const FunctionSchema = Schema.declare(
  (input: unknown): input is (...args: never[]) => unknown =>
    typeof input === 'function',
);
const ServiceActorReleasePropsSchema = Schema.Struct({
  version: VersionSchema,
  db: QueryDbSchema,
  exposedModels: Schema.Record(Schema.String, Schema.declare(isModel)),
  authentication: AuthenticationPolicySchema,
  contracts: Schema.optionalKey(
    Schema.Record(
      Schema.String,
      Schema.declare((value: unknown): value is IServiceContracts[string] =>
        isServiceContract(value),
      ),
    ),
  ),
  guards: Schema.optionalKey(OwnerGuardsSchema),
  selections: Schema.Record(
    Schema.String,
    Schema.declare(
      (input: unknown): input is ProjectionSelection =>
        input instanceof ProjectionSelection,
    ),
  ),
  authorize: Schema.optionalKey(FunctionSchema),
});
export type IServiceActorRelease<
  NAME extends string,
  VERSION extends number,
  DB extends IAnyQueryDbVersion,
  MODELS extends IAnyModels,
  EXTRA extends IClaimsSchema,
  SELECTIONS extends IQuerySelections,
  CONTRACTS extends IServiceContracts,
  AUTHORIZE_REQUIREMENTS,
  CREDENTIALS extends Schema.Codec<unknown, unknown>,
  GUARDS extends Readonly<Record<string, unknown>>,
> = {
  readonly kind: 'service';
  readonly contracts: CONTRACTS;
  readonly guards: {
    readonly [K in keyof GUARDS]: Extract<
      GUARDS[K],
      IAnyOwnerGuard | undefined
    >;
  };
  readonly name: NAME;
  readonly version: VERSION;
  readonly db: DB;
  readonly exposedModels: MODELS;
  readonly claimsSchema: IServiceActorClaimsSchema<EXTRA>;
  readonly authentication: IServiceAuthentication<CREDENTIALS, EXTRA>;
  readonly selections: SELECTIONS;
  readonly capturedSelections: ICapturedSelections<
    DB['models'],
    SELECTIONS,
    typeof serviceActorClaimsSchema.Type
  >;
  readonly authorize?: IServiceActorAuthorization<
    IServiceActorClaimsSchema<EXTRA>['Type'],
    AUTHORIZE_REQUIREMENTS,
    DB['models']
  >;
  readonly __authorizeRequirements?: AUTHORIZE_REQUIREMENTS;
};

export function makeServiceActorRelease<
  const CREDENTIALS extends Schema.Codec<unknown, unknown>,
  const NAME extends string,
  const VERSION extends number,
  const DB extends IAnyQueryDbVersion,
  const MODELS extends IAnyModels,
  const SELECTIONS extends IQuerySelections,
  const EXTRA extends IClaimsSchema = Schema.Struct<{}>,
  AUTHORIZE_REQUIREMENTS = never,
  const CONTRACTS extends IServiceContracts = {},
  const GUARDS extends Readonly<Record<string, unknown>> = {},
>(
  actorDefinition: {
    name: NAME;
  },
  props: {
    version: VERSION;
    db: DB;
    exposedModels: MODELS;
    authentication: IServiceAuthentication<CREDENTIALS, EXTRA>;
    contracts?: CONTRACTS &
      IValidActorContracts<
        CONTRACTS,
        MODELS,
        IServiceActorClaimsSchema<EXTRA>['Type']
      >;
    guards?: GUARDS &
      IOwnerGuards<
        CONTRACTS,
        DB['models'],
        IServiceActorClaimsSchema<EXTRA>['Type'],
        'actor',
        unknown
      > &
      Record<Exclude<keyof GUARDS, keyof CONTRACTS>, never>;
    selections: SELECTIONS & IValidQuerySelections<DB['models'], SELECTIONS>;
    authorize?: IServiceActorAuthorization<
      IServiceActorClaimsSchema<EXTRA>['Type'],
      AUTHORIZE_REQUIREMENTS,
      DB['models']
    >;
  },
): NoInfer<
  IServiceActorRelease<
    NAME,
    VERSION,
    DB,
    MODELS,
    EXTRA,
    SELECTIONS,
    CONTRACTS,
    AUTHORIZE_REQUIREMENTS,
    CREDENTIALS,
    GUARDS
  >
>;
export function makeServiceActorRelease(
  actorDefinition: {
    name: string;
  },
  props: unknown,
): unknown {
  if (
    typeof props === 'object' &&
    props !== null &&
    'contracts' in props &&
    typeof props.contracts === 'object' &&
    props.contracts !== null
  ) {
    mapValues(props.contracts, value =>
      Schema.decodeUnknownSync(Schema.declare(isServiceContract))(value),
    );
  }
  const name = Schema.decodeUnknownSync(
    Schema.Struct({ name: Schema.NonEmptyString }),
    { onExcessProperty: 'error' },
  )(actorDefinition).name;
  const decodedProps = Schema.decodeUnknownSync(
    ServiceActorReleasePropsSchema,
    {
      onExcessProperty: 'error',
    },
  )(props);
  const { authentication } = decodedProps;
  const claimsSchema = completeActorClaims(
    serviceActorClaimsSchema,
    authentication.claimsSchema,
  );
  for (const contract of Object.values(decodedProps.contracts ?? {})) {
    if (contract.claims !== undefined) {
      assertClaimsRequirements(claimsSchema, contract.claims);
    }
  }
  const fields = {
    name,
    version: decodedProps.version,
    db: decodedProps.db,
    exposedModels: { ...decodedProps.exposedModels },
    authentication,
    claimsSchema,
    contracts: { ...decodedProps.contracts },
    guards: { ...decodedProps.guards },
    selections: { ...decodedProps.selections },
    capturedSelections: captureSelections(
      decodedProps.db,
      decodedProps.selections,
      serviceActorClaimsSchema,
    ),
    ...(decodedProps.authorize === undefined
      ? {}
      : { authorize: decodedProps.authorize }),
  };
  return Object.assign(new ServiceActorRelease(), fields);
}
