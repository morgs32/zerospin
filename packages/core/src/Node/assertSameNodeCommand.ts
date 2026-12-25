import {
  makeNodeCommandInputConflictError,
  makeZerospinError,
} from '@zerospin/error';
import { isEqual } from 'es-toolkit';

import { sameServiceSessionBinding } from '../identity/assertSessionClaims.ts';

import type { NodeCommandAllocationSchema } from './NodeCommandCoverage.ts';

/** The same immutable command may be held with less allocation knowledge. */
export function assertSameNodeCommand<
  RETAINED extends typeof NodeCommandAllocationSchema.Type & {
    claims?: unknown;
  },
  REQUESTED extends typeof NodeCommandAllocationSchema.Type & {
    claims?: unknown;
  },
>(retained: RETAINED, requested: REQUESTED) {
  const {
    id: _retainedId,
    nodeId: _retainedNodeId,
    nodeIndex: _retainedNodeIndex,
    pushIndex: _retainedPushIndex,
    claims: retainedClaims,
    ...retainedInput
  } = retained;
  const {
    id: _requestedId,
    nodeId: _requestedNodeId,
    nodeIndex: _requestedNodeIndex,
    pushIndex: _requestedPushIndex,
    claims: requestedClaims,
    ...requestedInput
  } = requested;
  // Service rows recover the current deadline from the Node. A tab journal can
  // still carry the previous deadline for that same verified binding.
  const sameBinding =
    'serviceName' in retained && 'serviceName' in requested
      ? sameServiceSessionBinding(retainedClaims, requestedClaims)
      : isEqual(retainedClaims, requestedClaims);
  if (!sameBinding || !isEqual(retainedInput, requestedInput)) {
    throw makeNodeCommandInputConflictError();
  }
  if (
    retained.nodeId !== null &&
    requested.nodeId !== null &&
    ((retained.id !== null &&
      requested.id !== null &&
      retained.id !== requested.id) ||
      retained.nodeId !== requested.nodeId ||
      retained.nodeIndex !== requested.nodeIndex ||
      retained.pushIndex !== requested.pushIndex)
  ) {
    throw makeZerospinError('session-staged-coordinate-conflict');
  }
}
