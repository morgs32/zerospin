import type * as Schema from 'effect/Schema';

import { AggregateActorDefinition } from '../aggregateActor/defineAggregateActor.ts';
import {
  constructAggregateActorRelease,
  type IAggregateActorRelease,
  type IAggregateActorReleaseProps,
  type IValidActorContracts,
} from '../aggregateActor/make/constructAggregateActorRelease/constructAggregateActorRelease.ts';
import type { IAggregateApiDependencies } from '../contracts/aggregateApiDependencies.ts';
import type { IOwnerGuards } from '../contracts/ownerGuards.ts';
import type {
  IAggregateContracts,
  IServiceContracts,
} from '../contracts/types.ts';
import type { IIdentityShape } from '../identity/makeIdentity.ts';
import type {
  IClaimsSchema,
  IServiceActorClaimsSchema,
  IServiceAuthentication,
} from '../identity/types.ts';
import type {
  IAnyQueryDbVersion,
  IQuerySelections,
  IValidQuerySelections,
} from '../models/make/makeQueryDbVersion.ts';
import type { IAnyModels } from '../models/types.ts';
import { ServiceActorDefinition } from '../serviceActor/defineServiceActor.ts';
import {
  constructServiceActorRelease,
  type IServiceActorRelease,
} from '../serviceActor/make/constructServiceActorRelease.ts';
import type { IServiceActorAuthorization } from '../serviceActor/types.ts';

export function makeActor<
  const CREDENTIALS extends Schema.Codec<unknown, unknown>,
  const NAME extends string,
  const VERSION extends number,
  const DB extends IAnyQueryDbVersion,
  const MODELS extends IAnyModels,
  const SELECTIONS extends IQuerySelections,
  const CONTRACTS extends IAggregateContracts,
  const EXTRA extends IClaimsSchema = Schema.Struct<{}>,
  AUTHORIZE_REQUIREMENTS = never,
  const DEPENDENCIES extends IAggregateApiDependencies = {},
  const IDENTITY extends IIdentityShape | undefined = undefined,
>(
  props: {
    definition: AggregateActorDefinition<NAME>;
  } & IAggregateActorReleaseProps<
    VERSION,
    DB,
    MODELS,
    EXTRA,
    SELECTIONS,
    CONTRACTS,
    AUTHORIZE_REQUIREMENTS,
    CREDENTIALS,
    DEPENDENCIES,
    IDENTITY
  >,
): NoInfer<
  IAggregateActorRelease<
    NAME,
    VERSION,
    DB,
    MODELS,
    EXTRA,
    SELECTIONS,
    CONTRACTS,
    AUTHORIZE_REQUIREMENTS,
    CREDENTIALS,
    DEPENDENCIES,
    IDENTITY
  >
>;
export function makeActor<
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
>(props: {
  definition: ServiceActorDefinition<NAME>;
  version: VERSION;
  db: DB;
  models: MODELS;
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
}): NoInfer<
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

export function makeActor({
  definition,
  ...props
}: {
  definition: AggregateActorDefinition | ServiceActorDefinition;
}): unknown {
  if (definition instanceof AggregateActorDefinition) {
    return constructAggregateActorRelease(definition, props);
  }
  if (definition instanceof ServiceActorDefinition) {
    return constructServiceActorRelease(definition, props);
  }
  throw new Error('A canonical Actor definition is required');
}
