import { makeMediaLibrary } from '@zerospin/media-library/server';

export const attachments = makeMediaLibrary({
  bucketBinding: 'PUBLIC_FILES',
  cacheControl: 'private, no-store',
  maxBytes: 5 * 1024 * 1024,
  acceptedContentTypes: ['image/png', 'text/plain'],
});
