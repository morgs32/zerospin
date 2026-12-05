import type { IAggregateNodeSnapshot } from '@zerospin/core/AggregateNode/AggregateNode';

/** The shared Node may be blocked by another tab's rejection. Only its Session sees the failure. */
export function sessionNodeState<S extends IAggregateNodeSnapshot['state']>(
  state: S,
  sessionId: string | undefined,
) {
  if (
    !state.admissionRejection ||
    state.admissionRejection.sessionId === sessionId
  ) {
    return state;
  }
  return {
    ...state,
    admissionRejection: null,
    failure: state.localAvailability === 'failed' ? state.failure : null,
  };
}
