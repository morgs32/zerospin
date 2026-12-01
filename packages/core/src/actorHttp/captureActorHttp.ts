import {
  createMultiMatcher,
  type MatchParams,
  type MultiMatcher,
} from '@remix-run/route-pattern/match';
import { mapValues } from 'es-toolkit';

import type { IContractReadDb } from '../contracts/make/makeContractReadDb.ts';
import type { IAnyModels } from '../models/types.ts';

export interface IActorGetRoute {
  readonly actorName: string;
  readonly actorVersion: number;
  readonly routeUrl: string;
}

export interface IMediaLibraryFile {
  readonly serviceName: string;
  readonly serviceVersion: number;
  readonly assetId: string;
}

export type IActorGetResult = Response | IMediaLibraryFile;

export interface IActorHttp<
  PATTERNS extends string = string,
  MODELS extends IAnyModels = IAnyModels,
> {
  readonly GET: {
    readonly [P in PATTERNS]: (input: {
      params: MatchParams<P>;
      request: Request;
      db: IContractReadDb<MODELS>;
    }) => IActorGetResult | Promise<IActorGetResult>;
  };
}

export interface ICapturedActorHttp extends IActorHttp {
  readonly models: IAnyModels;
  readonly match: MultiMatcher<IActorHttp['GET'][string]>['match'];
}

/** Bind the route patterns and their model scope when the Actor release is constructed. */
export function captureActorHttp(
  http: IActorHttp | undefined,
  models: IAnyModels,
  inherited?: ICapturedActorHttp,
): ICapturedActorHttp | undefined {
  if (!http) {
    if (inherited) {
      mapValues(inherited.models, (model, name) => {
        if (models[name] !== model) {
          throw new Error(
            `Inherited Actor GET requires its original model ${name}`,
          );
        }
      });
    }
    return inherited;
  }

  const matcher = createMultiMatcher<IActorHttp['GET'][string]>();
  mapValues(http.GET, (handler, pattern) => matcher.add(pattern, handler));
  return { GET: http.GET, models, match: url => matcher.match(url) };
}
