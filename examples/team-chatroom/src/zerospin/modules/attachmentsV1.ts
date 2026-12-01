import { defineMediaLibrary } from '@zerospin/media-library/browser';
import { makeMediaLibraryV1 } from '@zerospin/media-library/server';

export const attachmentsV1 = makeMediaLibraryV1(
  defineMediaLibrary({ name: 'attachments' }),
  {
    bucketBinding: 'PUBLIC_FILES',
    cacheControl: 'private, no-store',
    maxBytes: 5 * 1024 * 1024,
    acceptedContentTypes: ['image/png', 'text/plain'],
  },
);
