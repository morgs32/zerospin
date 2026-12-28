import { makeZerospinError, prettyUnknownFailure } from '@zerospin/error';

export function archiveTransportFailure(cause: unknown) {
  return makeZerospinError({
    code: 'actor-archive-transport-failed',
    cause: prettyUnknownFailure(cause),
  });
}
