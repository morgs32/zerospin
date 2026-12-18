/**
 * Make one transport attempt per Durable Object outbox delivery. On failure,
 * retain the pending rows and the in-memory failure for one second. Only the
 * Repo alarm schedules retries. An explicit caller checks committed coverage
 * first and receives the saved failure while its queue is cooling down.
 * Scope recorded command retries by destination Chain until destinationOutcome
 * commits, then by source position for each continuation. Scope external
 * assignment retries by owner release. Preserve authored provider retry policy
 * and the browser's offline retry policy.
 *
 * @bad Persist retry counters or retryAt in ordinary pending rows.
 * @bad Keep a queue busy with a retry loop, a sleep or a second alarm.
 * @bad Reissue a provider request when the VersionRepo has saved its outcome.
 */
export {};
