import type { IAnyModels, IInferResource } from '../models/types.ts';

export interface IMediaLibraryFile {
  readonly kind: 'mediaLibraryFile';
  readonly serviceName: string;
  readonly serviceVersion: number;
  readonly assetId: string;
}

export type IActorGetDb<MODELS extends IAnyModels> = {
  readonly query: {
    readonly [K in keyof MODELS]: {
      findFirst(options: {
        where: { id: { eq: string } };
      }): IInferResource<MODELS[K]> | undefined;
    };
  };
};

export type IActorHttp<MODELS extends IAnyModels> = {
  readonly cacheControl?: Readonly<Record<string, string>>;
  readonly GET: Readonly<
    Record<
      string,
      {
        handle(input: {
          params: Readonly<Record<string, string>>;
          db: IActorGetDb<MODELS>;
        }):
          | Response
          | IMediaLibraryFile
          | Promise<Response | IMediaLibraryFile>;
      }['handle']
    >
  >;
};
