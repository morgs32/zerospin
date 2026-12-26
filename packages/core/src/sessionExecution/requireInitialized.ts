import { makeZerospinError } from '@zerospin/error';

export function requireInitialized<T>(initialized: T | null): T {
  if (initialized === null) {
    throw makeZerospinError({
      code: 'session-not-initialized',
      message: 'Session store is not initialized',
    });
  }
  return initialized;
}
