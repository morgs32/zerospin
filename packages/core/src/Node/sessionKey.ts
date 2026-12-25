import * as Schema from 'effect/Schema';

import { serviceSessionBinding } from '../identity/assertSessionClaims.ts';
import {
  canonicalSessionIdentity,
  sessionIdentity,
} from '../identity/sameSessionIdentity.ts';

/** Preserve Node work across an expiry or role change for the same verified Actor. */
export function sessionKey(identity: unknown) {
  if (
    typeof identity === 'object' &&
    identity !== null &&
    ('aggregateName' in identity || 'serviceName' in identity) &&
    'claims' in identity &&
    Schema.is(Schema.Record(Schema.String, Schema.Unknown))(identity.claims)
  ) {
    return hashNodeValue({
      ...identity,
      claims:
        'aggregateName' in identity
          ? sessionIdentity(identity.claims)
          : serviceSessionBinding(identity.claims),
    });
  }
  return hashNodeValue(identity);
}

export async function hashNodeValue(value: unknown): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(
      canonicalSessionIdentity(Schema.decodeUnknownSync(Schema.Json)(value)),
    ),
  );
  return [...new Uint8Array(digest)]
    .map(byte => byte.toString(16).padStart(2, '0'))
    .join('');
}
