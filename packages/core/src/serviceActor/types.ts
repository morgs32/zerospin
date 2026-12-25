import type { IAnyActorRelease, IAuthorization } from '../actor/types.ts';
import type { IIdentityShape } from '../identity/makeIdentity.ts';
import type { ISelection } from '../models/make/makeQueryDbVersion.ts';
import type { IAnyModels } from '../models/types.ts';
export type IServiceQuerySelections = Readonly<Record<string, ISelection>>;
export type IServiceActorAuthorization<
  CLAIMS = Readonly<Record<string, unknown>>,
  R = never,
  MODELS extends IAnyModels = IAnyModels,
  IDENTITY extends IIdentityShape = IIdentityShape,
  ACCESS = void,
> = IAuthorization<'service', MODELS, IDENTITY, CLAIMS, ACCESS, R>;
export type IAnyServiceActorRelease = IAnyActorRelease<'service'>;
