import { minBy, sortBy } from 'es-toolkit';

export function partition<PAIR extends { projectName: string; file: string }>(
  pairs: PAIR[],
  durations: Record<string, Record<string, number>>,
  count: number,
) {
  const measured = pairs.map(pair => {
    const duration = durations[pair.projectName]?.[pair.file];
    return {
      pair,
      duration:
        duration && Number.isSafeInteger(duration) && duration > 0
          ? duration
          : undefined,
    };
  });
  // Use the 90th percentile of current files. An obsolete long-running
  // fixture shouldn't make the next new spec look expensive.
  const known = measured
    .flatMap(({ duration }) => (duration ? [duration] : []))
    .sort((leftMs, rightMs) => leftMs - rightMs);
  const fallback = known[Math.ceil(known.length * 0.9) - 1] ?? 1;
  const ordered = sortBy(measured, [
    ({ duration }) => -(duration ?? fallback),
    ({ pair }) => pair.projectName,
    ({ pair }) => pair.file,
  ]);
  const shards = Array.from({ length: count }, () => ({
    pairs: new Array<PAIR>(),
    total: 0,
  }));
  for (const { pair, duration } of ordered) {
    const shard = minBy(shards, shard => shard.total)!;
    shard.pairs.push(pair);
    shard.total += duration ?? fallback;
  }
  return shards.map(shard => shard.pairs);
}
