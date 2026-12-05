/** The fixed-schema standalone Aggregate executor identifies commands by its own durable producer position. */
export const makeNodeCommandId = (
  nodeId: string,
  pushIndex: number,
): `cmd_${string}` =>
  `cmd_${encodeURIComponent(JSON.stringify(['node', nodeId, pushIndex]))}`;
