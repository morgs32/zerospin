import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import {
  captureActorHttp,
  type IActorHttp,
  type IActorHttpHandler,
  type ICapturedActorHttp,
} from '../../../actorHttp/captureActorHttp.ts';
import '@zerospin/server-only';

import type { IAssertContractOperationsInModels } from '../../../contracts/assertOperationsUseModels.ts';
import type { IExternalContractDefinition } from '../../../contracts/externalContract.ts';
import { isAggregateContract } from '../../../contracts/make/constructContractRelease.ts';
import type { IInvalidReadProjectionNames } from '../../../contracts/readProjection.ts';
import type {
  IAggregateContracts,
  IAnyContracts,
  IContractRelease,
  IInferContractExecutionRequirements,
} from '../../../contracts/types.ts';
import { VersionSchema } from '../../../declaration/VersionSchema.ts';
import {
  aggregateActorClaimsSchema,
  assertInheritedActorClaims,
  completeActorClaims,
} from '../../../identity/actorClaimsSchema.ts';
import { AuthenticationPolicySchema } from '../../../identity/AuthenticationPolicySchema.ts';
import type {
  IAggregateActorClaimsSchema,
  IAggregateAuthentication,
  IClaimsSchema,
} from '../../../identity/types.ts';
import { isModel } from '../../../models/make/makeModelVersion.ts';
import {
  captureSelections,
  QueryDbSchema,
  QuerySelection,
  type IAnyQueryDbVersion,
  type ICapturedSelections,
  type IQuerySelections,
  type IValidQuerySelections,
} from '../../../models/make/makeQueryDbVersion.ts';
import type { IAnyModels } from '../../../models/types.ts';
import type {
  IAggregateActorAuthorization,
  IAnyAggregateActorRelease,
} from '../../types.ts';

const allowAggregateSession = () => Effect.void;

class AggregateActorRelease {
  readonly kind = 'aggregate';
}
export const AggregateActorReleaseSchema = Schema.declare(
  (input: unknown): input is IAnyAggregateActorRelease =>
    input instanceof AggregateActorRelease,
);
const FunctionSchema = Schema.declare(
  (input: unknown): input is (...args: never[]) => unknown =>
    typeof input === 'function',
);
const ActorHttpMethodSchema = Schema.optionalKey(
  Schema.Record(
    Schema.String,
    Schema.declare(
      (input: unknown): input is IActorHttpHandler =>
        typeof input === 'function',
    ),
  ),
);
const AggregateActorReleasePropsSchema = Schema.Struct({
  version: VersionSchema,
  db: QueryDbSchema,
  exposedModels: Schema.Record(Schema.String, Schema.declare(isModel)),
  authentication: AuthenticationPolicySchema,
  selections: Schema.Record(
    Schema.String,
    Schema.declare(
      (input: unknown): input is QuerySelection =>
        input instanceof QuerySelection,
    ),
  ),
  contracts: Schema.Record(
    Schema.String,
    Schema.declare((input: unknown): input is IAggregateContracts[string] =>
      isAggregateContract(input),
    ),
  ),
  authorize: Schema.optionalKey(FunctionSchema),
  http: Schema.optionalKey(
    Schema.Struct({
      GET: ActorHttpMethodSchema,
      POST: ActorHttpMethodSchema,
    }),
  ),
});

type IValidActorContractOperations<
  CONTRACT extends IContractRelease,
  MODELS extends IAnyModels,
> =
  IAssertContractOperationsInModels<CONTRACT, MODELS> extends CONTRACT
    ? unknown
    : IAssertContractOperationsInModels<CONTRACT, MODELS>;

export type IValidActorContracts<
  CONTRACTS extends IAnyContracts,
  MODELS extends IAnyModels,
  CLAIMS,
> = {
  [K in keyof CONTRACTS]: CONTRACTS[K] extends {
    readonly external: IExternalContractDefinition;
  }
    ? never
    : K extends CONTRACTS[K]['commandName']
      ? ([IInvalidReadProjectionNames<CONTRACTS[K]['models'], MODELS>] extends [
          never,
        ]
          ? unknown
          : never) &
          IValidActorContractOperations<CONTRACTS[K], MODELS> &
          ([NonNullable<CONTRACTS[K]['claims']>] extends [never]
            ? unknown
            : CLAIMS extends NonNullable<CONTRACTS[K]['claims']>['Type']
              ? unknown
              : never)
      : never;
};

export type IAggregateActorReleaseProps<
  VERSION extends number,
  DB extends IAnyQueryDbVersion,
  MODELS extends IAnyModels,
  EXTRA extends IClaimsSchema,
  SELECTIONS extends IQuerySelections,
  CONTRACTS extends IAggregateContracts,
  AUTHORIZE_REQUIREMENTS,
  CREDENTIALS extends Schema.Codec<unknown, unknown> = Schema.Codec<
    unknown,
    unknown
  >,
  PATTERNS extends string = string,
  POST_PATTERNS extends string = string,
> = {
  version: VERSION;
  http?: IActorHttp<PATTERNS, DB['models'], POST_PATTERNS>;
  authentication: IAggregateAuthentication<CREDENTIALS, EXTRA>;
  db: DB;
  exposedModels: MODELS;
  selections: SELECTIONS & IValidQuerySelections<DB['models'], SELECTIONS>;
  contracts: CONTRACTS &
    IValidActorContracts<
      CONTRACTS,
      MODELS,
      IAggregateActorClaimsSchema<EXTRA>['Type']
    >;
  authorize?: IAggregateActorAuthorization<
    IAggregateActorClaimsSchema<EXTRA>['Type'],
    AUTHORIZE_REQUIREMENTS
  >;
};

export type IAggregateActorRelease<
  NAME extends string,
  VERSION extends number,
  DB extends IAnyQueryDbVersion,
  MODELS extends IAnyModels,
  EXTRA extends IClaimsSchema,
  SELECTIONS extends IQuerySelections,
  CONTRACTS extends IAggregateContracts,
  AUTHORIZE_REQUIREMENTS,
  CREDENTIALS extends Schema.Codec<unknown, unknown> = Schema.Codec<
    unknown,
    unknown
  >,
  AUTHORIZE extends IAnyAggregateActorRelease['authorize'] =
    IAggregateActorAuthorization<
      IAggregateActorClaimsSchema<EXTRA>['Type'],
      AUTHORIZE_REQUIREMENTS
    >,
> = {
  readonly http?: ICapturedActorHttp;
  readonly kind: 'aggregate';
  readonly name: NAME;
  readonly version: VERSION;
  readonly db: DB;
  readonly exposedModels: MODELS;
  readonly claimsSchema: IAggregateActorClaimsSchema<EXTRA>;
  readonly authentication: IAggregateAuthentication<CREDENTIALS, EXTRA>;
  readonly selections: SELECTIONS;
  readonly capturedSelections: ICapturedSelections<
    DB['models'],
    SELECTIONS,
    typeof aggregateActorClaimsSchema.Type
  >;
  readonly contracts: CONTRACTS;
  readonly __contractRequirements?: IInferContractExecutionRequirements<
    CONTRACTS[keyof CONTRACTS]
  >;
  readonly authorize: AUTHORIZE;
  readonly __authorizeRequirements?: AUTHORIZE_REQUIREMENTS;
};

export function makeAggregateActorRelease<
  const CREDENTIALS extends Schema.Codec<unknown, unknown>,
  const NAME extends string,
  const VERSION extends number,
  const DB extends IAnyQueryDbVersion,
  const MODELS extends IAnyModels,
  const SELECTIONS extends IQuerySelections,
  const CONTRACTS extends IAggregateContracts,
  const EXTRA extends IClaimsSchema = Schema.Struct<{}>,
  AUTHORIZE_REQUIREMENTS = never,
  const PATTERNS extends string = string,
  const POST_PATTERNS extends string = string,
>(
  actorDefinition: { name: NAME },
  props: IAggregateActorReleaseProps<
    VERSION,
    DB,
    MODELS,
    EXTRA,
    SELECTIONS,
    CONTRACTS,
    AUTHORIZE_REQUIREMENTS,
    CREDENTIALS,
    PATTERNS,
    POST_PATTERNS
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
    CREDENTIALS
  >
>;
export function makeAggregateActorRelease(
  actorDefinition: { name: string },
  props: unknown,
): unknown {
  return constructAggregateActorRelease(actorDefinition, props);
}

/** Capture the completed declaration, reusing inherited selections. */
export function constructAggregateActorRelease(
  actorDefinition: { name: string },
  props: unknown,
  previous?: IAnyAggregateActorRelease,
) {
  const { name } = Schema.decodeUnknownSync(
    Schema.Struct({ name: Schema.NonEmptyString }),
    { onExcessProperty: 'error' },
  )(actorDefinition);
  const {
    version,
    db,
    exposedModels,
    authentication,
    selections,
    contracts,
    authorize,
    http,
  } = Schema.decodeUnknownSync(AggregateActorReleasePropsSchema, {
    onExcessProperty: 'error',
  })(props);
  const claimsSchema = completeActorClaims(
    aggregateActorClaimsSchema,
    authentication.claimsSchema,
  );
  if (
    previous &&
    previous.authentication.claimsSchema !== authentication.claimsSchema &&
    authorize !== allowAggregateSession &&
    authorize === previous.authorize
  ) {
    assertInheritedActorClaims(previous.claimsSchema, claimsSchema);
  }
  const capturedHttp = captureActorHttp(http, db.models, previous?.http);
  return Object.assign(new AggregateActorRelease(), {
    name,
    version,
    db,
    exposedModels,
    authentication,
    claimsSchema,
    selections,
    capturedSelections: captureSelections(
      db,
      selections,
      aggregateActorClaimsSchema,
      previous,
    ),
    contracts,
    ...(capturedHttp ? { http: capturedHttp } : {}),
    authorize: authorize ?? allowAggregateSession,
  });
}
