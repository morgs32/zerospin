import type { IAnyActorRelease, IAuthorization } from '../actor/types.ts';
import type { IIdentityShape } from '../identity/makeIdentity.ts';
import type { ISelection } from '../models/make/makeQueryDbVersion.ts';
import type { IAnyModels } from '../models/types.ts';

export type IAggregateQuerySelections = Readonly<Record<string, ISelection>>;

export type IAggregateActorAuthorization<
  R = never,
  MODELS extends IAnyModels = IAnyModels,
  IDENTITY extends IIdentityShape = IIdentityShape,
  ACCESS = void,
> = IAuthorization<'aggregate', MODELS, IDENTITY, ACCESS, R>;
export type IAnyAggregateActorRelease = IAnyActorRelease<'aggregate'>;
