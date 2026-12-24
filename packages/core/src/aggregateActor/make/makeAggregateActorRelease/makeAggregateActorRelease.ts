import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import '@zerospin/server-only';

import { AggregateReleaseSchema } from '../../../aggregate/AggregateReleaseSchema.ts';
import type { IAggregateApiDependencies } from '../../../contracts/aggregateApiDependencies.ts';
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
import { compileIdentityBindings } from '../../../declaration/validateActorContracts.ts';
import { VersionSchema } from '../../../declaration/VersionSchema.ts';
import {
  aggregateActorClaimsSchema,
  aggregateIdentityClaims,
  aggregateSelectionFields,
  assertInheritedActorClaims,
  completeActorClaims,
} from '../../../identity/actorClaimsSchema.ts';
import { AggregateAuthenticationPolicySchema } from '../../../identity/AuthenticationPolicySchema.ts';
import type { IIdentityBindings } from '../../../identity/IdentityBindingsSchema.ts';
import type { IIdentityShape } from '../../../identity/makeIdentity.ts';
import type {
  IAggregateActorClaimsSchema,
  IAggregateAuthentication,
  IClaimsSchema,
} from '../../../identity/types.ts';
import { isModel } from '../../../models/make/makeModelVersion.ts';
import {
  captureSelections,
  isProjectionDescription,
  QueryDbSchema,
  type IAnyQueryDbVersion,
  type ICapturedSelections,
  type IQuerySelections,
  type IValidQuerySelections,
} from '../../../models/make/makeQueryDbVersion.ts';
import type { IAnyModels } from '../../../models/types.ts';
import type {
  IAggregateActorAuthorization,
  IAggregateActorInitialization,
  IAggregateActorSessionAccess,
  IAnyAggregateActorRelease,
} from '../../types.ts';

const allowAggregateSession = () => Effect.void;

class AggregateActorRelease {
  readonly kind = 'aggregate';
  #bindings?: IIdentityBindings;

  constructor(
    readonly name: string,
    readonly contracts: IAggregateContracts,
    readonly authentication: typeof AggregateAuthenticationPolicySchema.Type,
  ) {}

  // makeSystem validates the grant. A separately bundled release projects the
  // same facts from its own declaration without importing the whole System.
  get identityBindings() {
    const { identity } = this.authentication;
    if (!identity) return undefined;
    return (this.#bindings ??= compileIdentityBindings({
      actorName: this.name,
      contracts: this.contracts,
      identity,
    }));
  }
}
export const AggregateActorReleaseSchema = Schema.declare(
  (input: unknown): input is IAnyAggregateActorRelease =>
    input instanceof AggregateActorRelease,
);
const FunctionSchema = Schema.declare(
  (input: unknown): input is (...args: never[]) => unknown =>
    typeof input === 'function',
);
const AggregateActorReleasePropsSchema = Schema.Struct({
  version: VersionSchema,
  db: QueryDbSchema,
  exposedModels: Schema.Record(Schema.String, Schema.declare(isModel)),
  authentication: AggregateAuthenticationPolicySchema,
  selections: Schema.Record(
    Schema.String,
    Schema.declare(isProjectionDescription),
  ),
  contracts: Schema.Record(
    Schema.String,
    Schema.declare((input: unknown): input is IAggregateContracts[string] =>
      isAggregateContract(input),
    ),
  ),
  sessionAccess: Schema.optionalKey(
    Schema.Struct({
      aggregateApis: Schema.optionalKey(
        Schema.Record(Schema.NonEmptyString, AggregateReleaseSchema),
      ),
      check: FunctionSchema,
    }),
  ),
  authorize: Schema.optionalKey(FunctionSchema),
  initialize: Schema.optionalKey(FunctionSchema),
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
  [K in keyof CONTRACTS]: CONTRACTS[K] extends
    | {
        readonly external: IExternalContractDefinition;
      }
    | { readonly agentResource: unknown }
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

export type IAuthorizationClaims<EXTRA extends IClaimsSchema, IDENTITY> = [
  IDENTITY,
] extends [undefined]
  ? IAggregateActorClaimsSchema<EXTRA>['Type']
  : EXTRA['Type'];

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
  DEPENDENCIES extends IAggregateApiDependencies = {},
  IDENTITY extends IIdentityShape | undefined = undefined,
> = {
  version: VERSION;
  authentication: IAggregateAuthentication<CREDENTIALS, EXTRA, IDENTITY>;
  db: DB;
  exposedModels: MODELS;
  selections: SELECTIONS & IValidQuerySelections<DB['models'], SELECTIONS>;
  contracts: CONTRACTS &
    IValidActorContracts<
      CONTRACTS,
      MODELS,
      IAuthorizationClaims<EXTRA, IDENTITY>
    >;
  sessionAccess?: IAggregateActorSessionAccess<DB['models'], DEPENDENCIES>;
  authorize?: IAggregateActorAuthorization<
    IAuthorizationClaims<EXTRA, IDENTITY>,
    AUTHORIZE_REQUIREMENTS,
    DB['models'],
    IDENTITY
  >;
  initialize?: IAggregateActorInitialization<
    EXTRA['Type'],
    DB['models'],
    IDENTITY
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
  DEPENDENCIES extends IAggregateApiDependencies = IAggregateApiDependencies,
  IDENTITY extends IIdentityShape | undefined = undefined,
  AUTHORIZE extends IAnyAggregateActorRelease['authorize'] =
    IAggregateActorAuthorization<
      IAuthorizationClaims<EXTRA, IDENTITY>,
      AUTHORIZE_REQUIREMENTS,
      DB['models'],
      IDENTITY
    >,
> = {
  readonly kind: 'aggregate';
  readonly name: NAME;
  readonly version: VERSION;
  readonly db: DB;
  readonly exposedModels: MODELS;
  readonly claimsSchema: IDENTITY extends IIdentityShape
    ? ReturnType<typeof aggregateIdentityClaims<IDENTITY, EXTRA>>
    : IAggregateActorClaimsSchema<EXTRA>;
  readonly identityBindings?: IIdentityBindings;
  readonly initialize?: IAggregateActorInitialization<
    EXTRA['Type'],
    DB['models'],
    IDENTITY
  >;
  readonly authentication: IAggregateAuthentication<
    CREDENTIALS,
    EXTRA,
    IDENTITY
  >;
  readonly selections: SELECTIONS;
  readonly capturedSelections: ICapturedSelections<
    DB['models'],
    SELECTIONS,
    IDENTITY extends IIdentityShape
      ? Readonly<Record<string, string>>
      : typeof aggregateActorClaimsSchema.Type
  >;
  readonly contracts: CONTRACTS;
  readonly __contractRequirements?: IInferContractExecutionRequirements<
    CONTRACTS[keyof CONTRACTS]
  >;
  readonly sessionAccess?: IAggregateActorSessionAccess<
    DB['models'],
    DEPENDENCIES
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
  const DEPENDENCIES extends IAggregateApiDependencies = {},
  const IDENTITY extends IIdentityShape | undefined = undefined,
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
    sessionAccess,
    authorize,
    initialize,
  } = Schema.decodeUnknownSync(AggregateActorReleasePropsSchema, {
    onExcessProperty: 'error',
  })(props);
  const claimsSchema =
    authentication.identity === undefined
      ? completeActorClaims(
          aggregateActorClaimsSchema,
          authentication.claimsSchema,
        )
      : aggregateIdentityClaims(
          authentication.identity,
          authentication.claimsSchema ?? Schema.Struct({}),
        );
  if (authentication.identity && sessionAccess) {
    throw new Error('Actor identity policies use authorize for Session access');
  }
  if (initialize && !authentication.identity) {
    throw new Error('Actor initialization requires an identity declaration');
  }
  if (
    previous &&
    ((authorize !== allowAggregateSession &&
      authorize === previous.authorize) ||
      (initialize !== undefined && initialize === previous.initialize))
  ) {
    assertInheritedActorClaims(previous.claimsSchema, claimsSchema);
  }
  const fields = authentication.identity
    ? aggregateSelectionFields(
        authentication.identity,
        authentication.claimsSchema,
      )
    : aggregateActorClaimsSchema;
  const capturedSelections = captureSelections(
    db,
    selections,
    fields,
    previous,
  );
  if (previous) {
    for (const selection of Object.values(capturedSelections)) {
      for (const binding of selection.query.bindings) {
        if (
          binding.type === 'identity' &&
          !Object.hasOwn(fields.fields, binding.name)
        ) {
          throw new Error(
            `Inherited selection requires its original field ${binding.name}`,
          );
        }
      }
    }
  }
  return Object.assign(
    new AggregateActorRelease(name, contracts, authentication),
    {
      version,
      db,
      exposedModels,
      claimsSchema,
      selections,
      capturedSelections,
      ...(sessionAccess === undefined ? {} : { sessionAccess }),
      authorize: authorize ?? allowAggregateSession,
      ...(initialize === undefined ? {} : { initialize }),
    },
  );
}
