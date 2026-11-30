import { defineMediaLibrary } from '@zerospin/media-library/browser';
import { makeMediaLibraryV1 } from '@zerospin/media-library/server';

export const attachmentsV1 = makeMediaLibraryV1(
  defineMediaLibrary({ name: 'attachments' }),
  { bucketBinding: 'PUBLIC_FILES', cacheControl: 'private, no-store' },
);
