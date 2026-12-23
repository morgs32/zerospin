import type { INodeStream } from './types.ts';

/** Shared progress includes blocked work. Only the submitting Session sees its admission rejection. */
export function sessionNodeState<
  STATE extends INodeStream['snapshot']['state'],
>(state: STATE, sessionId: string | undefined) {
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
