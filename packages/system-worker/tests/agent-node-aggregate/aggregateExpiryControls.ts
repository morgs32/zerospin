export const aggregateExpiryScheduleState = { disabled: false, fail: false };

export const resetAggregateExpiryScheduleState = () => {
  aggregateExpiryScheduleState.disabled = false;
  aggregateExpiryScheduleState.fail = false;
};
