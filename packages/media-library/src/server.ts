import type { IMediaLibraryFile } from '@zerospin/core/actorHttp/captureActorHttp';
import type { IServiceDefinition } from '@zerospin/core/service/defineService';
import { makeServiceRelease } from '@zerospin/core/service/make/makeServiceRelease';

export function makeMediaLibraryV1<const NAME extends string>(
  definition: IServiceDefinition<NAME>,
  config: { bucketBinding: string; cacheControl?: string },
) {
  const release = makeServiceRelease(definition, { version: 1, models: {} });
  return Object.assign(release, {
    mediaLibrary: config,
    file(assetId: string): IMediaLibraryFile {
      return {
        serviceName: release.name,
        serviceVersion: release.version,
        assetId,
      };
    },
  });
}
