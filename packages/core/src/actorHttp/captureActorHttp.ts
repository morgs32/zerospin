import {
  createMultiMatcher,
  type MatchParams,
  type MultiMatcher,
} from '@remix-run/route-pattern/match';
import { mapValues } from 'es-toolkit';

import type { IContractReadDb } from '../contracts/make/makeContractReadDb.ts';
import type { IAnyModels } from '../models/types.ts';

export interface IActorHttpRoute {
  readonly actorName: string;
  readonly actorVersion: number;
  readonly routeUrl: string;
}

export type IActorHttpHandler<
  P extends string = string,
  MODELS extends IAnyModels = IAnyModels,
> = (input: {
  params: MatchParams<P>;
  request: Request;
  db: IContractReadDb<MODELS>;
  env: object;
}) => Response | Promise<Response>;

export interface IActorHttp<
  GET extends string = string,
  MODELS extends IAnyModels = IAnyModels,
  POST extends string = string,
> {
  readonly GET?: { readonly [P in GET]: IActorHttpHandler<P, MODELS> };
  readonly POST?: { readonly [P in POST]: IActorHttpHandler<P, MODELS> };
}

export interface ICapturedActorHttp {
  readonly models: IAnyModels;
  match(
    method: string,
    url: string,
  ): ReturnType<MultiMatcher<IActorHttpHandler>['match']> | undefined;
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
            `Inherited Actor HTTP requires its original model ${name}`,
          );
        }
      });
    }
    return inherited;
  }

  const matchers = new Map<string, MultiMatcher<IActorHttpHandler>>();
  mapValues(http, (routes, method) => {
    const matcher = createMultiMatcher<IActorHttpHandler>();
    mapValues(routes ?? {}, (handler, pattern) =>
      matcher.add(pattern, handler),
    );
    matchers.set(method, matcher);
  });
  return { models, match: (method, url) => matchers.get(method)?.match(url) };
}
