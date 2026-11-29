import type { IServiceContractExtension } from '../contracts/makeServiceContractExtension.ts';
import type { IServiceContracts } from '../contracts/types.ts';
import type { IDb } from '../drizzle/types.ts';
import type { IOwnerReleaseLayer } from '../execution/ownerReleaseLayer.ts';
import type { IAnyModels } from '../models/types.ts';
import type { IAnyServiceActorRelease } from '../serviceActor/types.ts';

export type IServiceReleaseIdentity<
  NAME extends string = string,
  VERSION extends number = number,
> = Readonly<{
  name: NAME;
  version: VERSION;
}>;

export type IServiceReleaseHistory<BRANCH, REBUILD = BRANCH> =
  | { readonly branchFrom?: never; readonly rebuildFrom?: never }
  | { readonly branchFrom: BRANCH; readonly rebuildFrom?: never }
  | { readonly branchFrom?: never; readonly rebuildFrom: REBUILD };

export type IServiceRelease<
  NAME extends string = string,
  MODELS extends IAnyModels = IAnyModels,
  CONTRACTS extends IServiceContracts = IServiceContracts,
  ACTORS extends Record<string, IAnyServiceActorRelease> = Record<
    string,
    IAnyServiceActorRelease
  >,
  VERSION extends number = number,
  SYSTEM extends IServiceContracts = IServiceContracts,
  EXTERNAL extends IServiceContracts = IServiceContracts,
  HISTORY extends IServiceReleaseHistory<IServiceReleaseIdentity<NAME>> =
    IServiceReleaseHistory<IServiceReleaseIdentity<NAME>>,
> = {
  readonly extensions: Readonly<Record<string, IServiceContractExtension>>;
  readonly actors: Readonly<ACTORS>;
  readonly layer?: IOwnerReleaseLayer;
  readonly definition: Readonly<{ name: NAME }>;
  readonly name: NAME;
  readonly version: VERSION;
  readonly models: Readonly<MODELS>;
  readonly contracts: Readonly<CONTRACTS>;
  readonly system: Readonly<SYSTEM>;
  readonly external: Readonly<EXTERNAL>;
} & HISTORY;
export interface IMediaLibraryBucket {
  get(key: string): Promise<{ body: ReadableStream<Uint8Array> } | null>;
  put(
    key: string,
    bytes: ArrayBuffer,
    options: { httpMetadata: { contentType: string } },
  ): Promise<unknown>;
}
export type IAnyServiceRelease = {
  readonly mediaLibrary?: {
    bucketBinding: string;
    serveFile(
      db: IDb,
      bucket: IMediaLibraryBucket,
      assetId: string,
    ): Promise<Response>;
    putFile(
      bucket: IMediaLibraryBucket,
      objectKey: string,
      bytes: ArrayBuffer,
      contentType: string,
    ): Promise<Response>;
  };
  readonly extensions: Readonly<Record<string, IServiceContractExtension>>;
  readonly actors: Readonly<Record<string, IAnyServiceActorRelease>>;
  readonly layer?: IOwnerReleaseLayer;
  readonly definition: Readonly<{ name: string }>;
  readonly name: string;
  readonly version: number;
  readonly models: IAnyModels;
  readonly contracts: IServiceContracts;
  readonly system: IServiceContracts;
  readonly external: IServiceContracts;
} & IServiceReleaseHistory<IServiceReleaseIdentity>;

export type IServiceRegistry = Readonly<Record<number, IAnyServiceRelease>>;
