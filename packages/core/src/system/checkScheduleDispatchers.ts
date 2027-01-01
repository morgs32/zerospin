/** Each scheduling Actor has exactly one eligible owner release. */
export function checkScheduleDispatchers(
  dispatchers: Readonly<Record<string, number>> | undefined,
  grants: readonly { name: string; version: number }[],
): string | undefined {
  for (const name of new Set([
    ...Object.keys(dispatchers ?? {}),
    ...grants.map(grant => grant.name),
  ])) {
    if (
      !grants.some(
        grant => grant.name === name && grant.version === dispatchers?.[name],
      )
    ) {
      return `Schedule dispatcher for ${name} must select a release with scheduled contracts`;
    }
  }
  return undefined;
}
