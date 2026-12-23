export const aggregateExpiryScheduleState: {
  disabled: boolean;
  fail: boolean;
  failAt: number | null;
  attempts: number[];
} = { disabled: false, fail: false, failAt: null, attempts: [] };

export const resetAggregateExpiryScheduleState = () => {
  aggregateExpiryScheduleState.disabled = false;
  aggregateExpiryScheduleState.attempts = [];
  aggregateExpiryScheduleState.fail = false;
  aggregateExpiryScheduleState.failAt = null;
};
