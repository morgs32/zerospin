import type { IAnyError } from '@zerospin/error';
import type { Effect } from 'effect';

import type { IAnyActorRelease, IAuthorization } from '../actor/types.ts';
import type {
  IAggregateApiDependencies,
  IBoundAggregateApis,
} from '../contracts/aggregateApiDependencies.ts';
import type { IActorAuthorizationReadDb } from '../contracts/make/makeContractReadDb.ts';
import type { IIdentityShape } from '../identity/makeIdentity.ts';
import type { ISelection } from '../models/make/makeQueryDbVersion.ts';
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
  IDENTITY extends IIdentityShape = IIdentityShape,
  ACCESS = void,
> = IAuthorization<'aggregate', MODELS, IDENTITY, CLAIMS, ACCESS, R>;
export type IAnyAggregateActorRelease = IAnyActorRelease<'aggregate'> & {
  readonly sessionAccess?: IAggregateActorSessionAccess;
};
