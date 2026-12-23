export const serviceExpiryScheduleState: {
  disabled: boolean;
  failAt: number | null;
} = { disabled: false, failAt: null };

export const resetServiceExpiryScheduleState = () => {
  serviceExpiryScheduleState.disabled = false;
  serviceExpiryScheduleState.failAt = null;
};
