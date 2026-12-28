import type { IZerospinErrorJson } from '@zerospin/error';

/** A pending release must leave the Node's local state and staged commands retryable. */
export function sessionFailureCode<CODE extends string>(failure: {
  code: CODE;
}) {
  return failure.code === 'owner-release-not-ready' && !('scope' in failure)
    ? 'session-access-unavailable'
    : failure.code;
}

export function sessionFailure<FAILURE extends IZerospinErrorJson>(
  failure: FAILURE,
) {
  const code = sessionFailureCode(failure);
  return {
    _tag: 'Failure' as const,
    failure: code === failure.code ? failure : { ...failure, code },
  };
}
