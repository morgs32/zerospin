import type { INodeStatus } from '@zerospin/core/Node/types';

export function canUseLocalView(state: INodeStatus) {
  return (
    state.localAvailability === 'available' &&
    state.authentication !== 'signed-out' &&
    state.authentication !== 'rejected' &&
    (!state.blockedWork ||
      (state.synchronization === 'blocked' &&
        (state.admissionRejection !== null || state.admissionBlocked === true)))
  );
}
