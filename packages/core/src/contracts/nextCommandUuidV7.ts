/** UUIDv7's 12-bit rand_a field is the counter. The remaining 62 bits are random. */
export function nextCommandUuidV7(previous: string | null, now: number) {
  // A Web Crypto UUID supplies random bits and an RFC 9562 variant in both runtimes.
  const random = crypto.randomUUID();
  let timestamp = now;
  let sequence = random.slice(15, 18);
  if (previous !== null) {
    const lastTimestamp = Number.parseInt(
      previous.slice(0, 8) + previous.slice(9, 13),
      16,
    );
    if (now <= lastTimestamp) {
      const next = Number.parseInt(previous.slice(15, 18), 16) + 1;
      if (next <= 0xfff) {
        timestamp = lastTimestamp;
        sequence = next.toString(16).padStart(3, '0');
      } else {
        timestamp = lastTimestamp + 1;
      }
    }
  }
  if (
    !Number.isSafeInteger(timestamp) ||
    timestamp < 0 ||
    timestamp > 0xffffffffffff
  ) {
    throw new RangeError(
      'Command timestamp exceeds the UUIDv7 timestamp range',
    );
  }
  const time = timestamp.toString(16).padStart(12, '0');
  return `${time.slice(0, 8)}-${time.slice(8)}-7${sequence}-${random.slice(19)}`;
}
