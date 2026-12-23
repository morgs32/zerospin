import type { IAnyError } from '@zerospin/error';
import type { Effect } from 'effect';

import type {
  IAggregateApiDependencies,
  IBoundAggregateApis,
} from '../contracts/aggregateApiDependencies.ts';
import type { ICommandOutcome } from '../contracts/CommandOutcomeSchema.ts';
import type { IActorAuthorizationReadDb } from '../contracts/make/makeContractReadDb.ts';
import type { IAggregateContracts, ICommand } from '../contracts/types.ts';
import type {
  IAggregateActorClaimsSchema,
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

export type IAggregateActorAuthorization<
  CLAIMS = Readonly<Record<string, unknown>>,
  R = never,
  MODELS extends IAnyModels = IAnyModels,
> = {
  bivarianceHack(props: {
    claims: CLAIMS;
    aggregateId: string;
    sessionName: string;
    db: IActorAuthorizationReadDb<MODELS>;
    executeCommand(
      command: Omit<ICommand, 'id'>,
    ): Effect.Effect<ICommandOutcome, IAnyError, never>;
  }): Effect.Effect<void, IAnyError, R>;
}['bivarianceHack'];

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
  readonly claimsSchema: IAggregateActorClaimsSchema<IClaimsSchema>;
  readonly authentication: IAggregateAuthentication;
  readonly sessionAccess?: IAggregateActorSessionAccess;
  readonly authorize: {
    bivarianceHack(props: unknown): Effect.Effect<void, IAnyError, unknown>;
  }['bivarianceHack'];
  readonly __authorizeRequirements?: unknown;
};
