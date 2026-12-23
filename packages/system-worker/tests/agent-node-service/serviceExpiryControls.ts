export const serviceExpiryScheduleState = { disabled: false, fail: false };

export const resetServiceExpiryScheduleState = () => {
  serviceExpiryScheduleState.disabled = false;
  serviceExpiryScheduleState.fail = false;
};
