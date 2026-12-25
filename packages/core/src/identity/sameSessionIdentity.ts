import { makeZerospinError } from '@zerospin/error';
import { isEqual } from 'es-toolkit';

type IClaims = Readonly<Record<string, unknown>>;

export function canonicalSessionIdentity(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    const encoded = JSON.stringify(value);
    if (encoded === undefined) throw new Error('Session identity must be JSON');
    return encoded;
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalSessionIdentity).join(',')}]`;
  }
  return `{${Object.entries(value)
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(
      ([key, child]) =>
        `${JSON.stringify(key)}:${canonicalSessionIdentity(child)}`,
    )
    .join(',')}}`;
}

/** Only stable verified fields own a producer. Claims and expiry are checked afresh. */
export function sessionIdentity(claims: IClaims): IClaims {
  return { aggregateId: claims.aggregateId, identity: claims.identity };
}

export function sameSessionIdentity(left: IClaims, right: IClaims): boolean {
  return isEqual(sessionIdentity(left), sessionIdentity(right));
}

/** Renewal may replace claims, but a changed grant needs a new locked definition. */
export function assertAggregateSessionClaims(
  expected: IClaims | undefined,
  actual: IClaims,
): void {
  if (
    expected !== undefined &&
    (!sameSessionIdentity(expected, actual) ||
      !isEqual(expected.identityBindings, actual.identityBindings))
  ) {
    throw makeZerospinError('session-claims-mismatch');
  }
}
