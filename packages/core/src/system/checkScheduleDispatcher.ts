/** Scheduling owners designate exactly one release with a schedule grant. */
export function checkScheduleDispatcher(
  dispatcher: number | undefined,
  eligibleVersions: readonly number[],
): string | undefined {
  if (dispatcher === undefined && eligibleVersions.length === 0) return;
  if (dispatcher === undefined || !eligibleVersions.includes(dispatcher)) {
    return 'Schedule dispatcher must select a release with scheduled contracts';
  }
  return undefined;
}
