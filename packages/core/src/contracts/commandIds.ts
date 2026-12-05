/** Canonical command IDs are opaque; only the admitting producer constructs them. */
export const makeNodeCommandId = (
  nodeId: string,
  pushIndex: number,
): `cmd_${string}` =>
  `cmd_${encodeURIComponent(JSON.stringify(['node', nodeId, pushIndex]))}`;
