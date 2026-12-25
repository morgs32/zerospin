/** Replay uses the receiving Actor's grant, even after fresh invocation ends.
 * Both Chain adapter requests and local execution must select the same version. */
export function findActorReplayGrant<GRANT>(
  actor:
    | {
        contracts: Readonly<Record<string, GRANT>>;
        deprecated: { contracts: Readonly<Record<string, GRANT>> };
      }
    | undefined,
  commandName: string,
) {
  return (
    actor?.contracts[commandName] ?? actor?.deprecated.contracts[commandName]
  );
}
