import type { IAnyError } from '@zerospin/error';
import type { IInferDecodedRow } from '@zerospin/shapes';
import type { Effect, Schema } from 'effect';

import type {
  IAggregateApiDependencies,
  IBoundAggregateApis,
} from '../contracts/aggregateApiDependencies.ts';
import type { ICommandOutcome } from '../contracts/CommandOutcomeSchema.ts';
import type { IActorAuthorizationReadDb } from '../contracts/make/makeContractReadDb.ts';
import type { IAggregateContracts, ICommand } from '../contracts/types.ts';
import type { IIdentityBindings } from '../identity/IdentityBindingsSchema.ts';
import type { IIdentityShape } from '../identity/makeIdentity.ts';
import type {
  IAggregateAuthentication,
  IClaimsSchema,
} from '../identity/types.ts';
import type {
  IAnyQueryDbVersion,
  IQuerySelections,
  ISelection,
} from '../models/make/makeQueryDbVersion.ts';
import type { IAnyModels } from '../models/types.ts';

import type { SessionAccessDenied } from './SessionAccessDenied.ts';

export type IAggregateQuerySelections = Readonly<Record<string, ISelection>>;

/** Succeed to allow this operation, or fail with SessionAccessDenied to refuse it. */
export type IAggregateActorSessionAccess<
  MODELS extends IAnyModels = IAnyModels,
  DEPENDENCIES extends IAggregateApiDependencies = IAggregateApiDependencies,
> = {
  readonly aggregateApis?: DEPENDENCIES;
  readonly check: {
    bivarianceHack(props: {
      aggregateId: string;
      userId: string;
      db: IActorAuthorizationReadDb<MODELS>;
      aggregateApis: string extends keyof DEPENDENCIES
        ? unknown
        : IBoundAggregateApis<DEPENDENCIES>;
    }): Effect.Effect<void, SessionAccessDenied | IAnyError>;
  }['bivarianceHack'];
};

type IExecuteCommand = {
  executeCommand(
    command: Omit<ICommand, 'id'>,
  ): Effect.Effect<ICommandOutcome, IAnyError, never>;
};

export type IAggregateActorAuthorization<
  CLAIMS = Readonly<Record<string, unknown>>,
  R = never,
  MODELS extends IAnyModels = IAnyModels,
  IDENTITY extends IIdentityShape | undefined = undefined,
> = {
  bivarianceHack(
    props: {
      claims: CLAIMS;
      aggregateId: string;
      sessionName: string;
      db: IActorAuthorizationReadDb<MODELS>;
    } & ([IDENTITY] extends [undefined]
      ? IExecuteCommand
      : { identity: IInferDecodedRow<NonNullable<IDENTITY>> }),
  ): Effect.Effect<
    void,
    IAnyError | ([IDENTITY] extends [undefined] ? never : SessionAccessDenied),
    R
  >;
}['bivarianceHack'];

export type IAggregateActorInitialization<
  CLAIMS,
  MODELS extends IAnyModels,
  IDENTITY extends IIdentityShape | undefined,
> = IDENTITY extends IIdentityShape
  ? (
      props: Parameters<
        IAggregateActorAuthorization<CLAIMS, never, MODELS, IDENTITY>
      >[0] &
        IExecuteCommand,
    ) => Effect.Effect<void, IAnyError>
  : never;

export type IAnyAggregateActorRelease = {
  readonly kind: 'aggregate';
  readonly name: string;
  readonly version: number;
  readonly db: IAnyQueryDbVersion;
  readonly exposedModels: IAnyModels;
  readonly selections: IQuerySelections;
  readonly capturedSelections: IAggregateQuerySelections;
  readonly contracts: IAggregateContracts;
  readonly __contractRequirements?: unknown;
  readonly claimsSchema: Schema.Struct<
    { aggregateId: typeof Schema.String } & IClaimsSchema['fields']
  >;
  readonly authentication: IAggregateAuthentication<
    Schema.Codec<unknown, unknown>,
    IClaimsSchema,
    IIdentityShape | undefined
  >;
  readonly identityBindings?: IIdentityBindings;
  readonly initialize?: {
    bivarianceHack(props: unknown): Effect.Effect<void, IAnyError>;
  }['bivarianceHack'];
  readonly sessionAccess?: IAggregateActorSessionAccess;
  readonly authorize: {
    bivarianceHack(
      props: unknown,
    ): Effect.Effect<void, IAnyError | SessionAccessDenied, unknown>;
  }['bivarianceHack'];
  readonly __authorizeRequirements?: unknown;
};
