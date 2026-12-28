import type { PublicFailureSchema } from '@zerospin/error';

import { isNodeAdmissionBackpressure } from './isNodeAdmissionBackpressure.ts';
import { isRenewalUnavailable } from './isRenewalUnavailable.ts';

/** A missing acknowledgement can hide a committed command. Retry the same push instead of recording a refusal. */
export function isAdmissionUncertain(failure: typeof PublicFailureSchema.Type) {
  if (failure.scope) return false;
  const { code, status } = failure;
  return (
    isNodeAdmissionBackpressure(failure) ||
    isRenewalUnavailable(code) ||
    code === 'command-admission-release-unavailable' ||
    code === 'node-admission-uncertain' ||
    code === 'node-admission-reply-mismatch' ||
    code === 'rpc-invocation-failed' ||
    code === 'rpc-envelope-invalid' ||
    code === 'error-serialization-failed' ||
    status === 408 ||
    status === 429 ||
    (status !== null && status >= 500)
  );
}
