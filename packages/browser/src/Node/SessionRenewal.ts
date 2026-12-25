import type * as Clock from 'effect/Clock';

/** A local deadline and a Gateway challenge both require a later verified expiry. */
export class SessionRenewal {
  required = false;

  constructor(
    private readonly clock: Clock.Clock,
    private readonly expiresAt: unknown,
  ) {}

  checkDeadline() {
    if (
      typeof this.expiresAt === 'number' &&
      this.expiresAt <= this.clock.currentTimeMillisUnsafe()
    ) {
      this.required = true;
    }
    return this.required;
  }

  // A challenge is authoritative even when this device's clock is behind.
  accepts(expiresAt: unknown) {
    if (
      typeof expiresAt === 'number' &&
      expiresAt <= this.clock.currentTimeMillisUnsafe()
    ) {
      return false;
    }
    return (
      !this.checkDeadline() ||
      (typeof expiresAt === 'number' &&
        (typeof this.expiresAt !== 'number' || expiresAt > this.expiresAt))
    );
  }
}
