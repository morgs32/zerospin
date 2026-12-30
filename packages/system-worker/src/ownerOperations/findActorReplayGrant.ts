/** Replay uses the originating Actor's receiving grant while the release supports it. */
export function findActorReplayGrant<GRANT>(
  actor:
    | {
        contracts: Readonly<Record<string, GRANT>>;
        historicalContracts: Readonly<Record<string, GRANT>>;
      }
    | undefined,
  inventory: Readonly<Record<string, unknown>>,
  commandName: string,
) {
  if (actor === undefined || !Object.hasOwn(inventory, commandName)) {
    return undefined;
  }
  if (Object.hasOwn(actor.contracts, commandName)) {
    return actor.contracts[commandName];
  }
  return Object.hasOwn(actor.historicalContracts, commandName)
    ? actor.historicalContracts[commandName]
    : undefined;
}
