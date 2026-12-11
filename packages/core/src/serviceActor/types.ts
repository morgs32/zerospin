import type { IAnyError } from '@zerospin/error';
import type { Effect } from 'effect';

import type { IActorAuthorizationReadDb } from '../contracts/make/makeContractReadDb.ts';
import type { IAnyOwnerGuard } from '../contracts/ownerGuards.ts';
import type { IServiceContracts } from '../contracts/types.ts';
import type {
  IClaimsSchema,
  IServiceActorClaimsSchema,
  IServiceAuthentication,
} from '../identity/types.ts';
import type {
  IAnyQueryDbVersion,
  IQuerySelections,
  ISelection,
} from '../models/make/makeQueryDbVersion.ts';
import type { IAnyModels } from '../models/types.ts';
export type IServiceQuerySelections = Readonly<Record<string, ISelection>>;
export type IServiceActorAuthorization<
  CLAIMS = Readonly<Record<string, unknown>>,
  R = never,
  MODELS extends IAnyModels = IAnyModels,
> = {
  bivarianceHack(props: {
    claims: CLAIMS;
    sessionName: string;
    db: IActorAuthorizationReadDb<MODELS>;
  }): Effect.Effect<void, IAnyError, R>;
}['bivarianceHack'];
export type IAnyServiceActorRelease = {
  readonly kind: 'service';
  readonly contracts: IServiceContracts;
  readonly guards: Readonly<Record<string, IAnyOwnerGuard | undefined>>;
  readonly name: string;
  readonly version: number;
  readonly db: IAnyQueryDbVersion;
  readonly exposedModels: IAnyModels;
  readonly selections: IQuerySelections;
  readonly capturedSelections: IServiceQuerySelections;
  readonly claimsSchema: IServiceActorClaimsSchema<IClaimsSchema>;
  readonly authentication: IServiceAuthentication;
  readonly authorize?: {
    bivarianceHack(props: unknown): Effect.Effect<void, IAnyError, unknown>;
  }['bivarianceHack'];
  readonly __authorizeRequirements?: unknown;
};
