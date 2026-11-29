import type { MatchParams } from '@remix-run/route-pattern/match';

export interface IActorGetAddress {
  readonly aggregateName: string;
  readonly aggregateVersion: number;
  readonly actorName: string;
  readonly actorVersion: number;
  readonly routeUrl: string;
}

export interface IMediaLibraryFile {
  readonly serviceName: string;
  readonly serviceVersion: number;
  readonly assetId: string;
}

export interface IActorHttp<PATTERNS extends string = string> {
  readonly GET: {
    readonly [P in PATTERNS]: (input: {
      params: MatchParams<P>;
    }) => IMediaLibraryFile;
  };
}
