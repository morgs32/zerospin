export const serviceExpiryScheduleState: {
  disabled: boolean;
  failAt: number | null;
  attempts: number[];
} = { disabled: false, failAt: null, attempts: [] };

export const resetServiceExpiryScheduleState = () => {
  serviceExpiryScheduleState.disabled = false;
  serviceExpiryScheduleState.attempts = [];
  serviceExpiryScheduleState.failAt = null;
};
