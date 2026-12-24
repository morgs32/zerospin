import type { IAggregateSessionOpenProof } from '@zerospin/core/aggregateSession/sessionIdentityBindings';
import {
  canonicalSessionIdentity,
  sessionIdentity,
} from '@zerospin/core/identity/sameSessionIdentity';
import { env } from 'cloudflare:workers';
import type * as Context from 'effect/Context';

import { readDevelopmentHistory } from '../developmentHistory.js';

import type { Initialized } from './Initialized.js';

type ISession = Context.Service.Shape<typeof Initialized>;

// Each browser operation starts a separate RPC batch. Prove that this exact
// identity and lock completed open without retaining credentials or a decision.
async function sessionOpenBinding(session: ISession, expiresAt: number | null) {
  const {
    systemId,
    aggregateName,
    aggregateVersion,
    aggregateSessionLock,
    claims,
  } = session;
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(env.ZEROSPIN_SECRET_KEY),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify'],
  );
  const data = encoder.encode(
    canonicalSessionIdentity([
      'zerospin-aggregate-session-open-v1',
      systemId,
      readDevelopmentHistory(systemId)?.id ?? null,
      aggregateName,
      aggregateVersion,
      aggregateSessionLock,
      sessionIdentity(claims),
      claims.identityBindings,
      expiresAt,
    ]),
  );
  return { key, data };
}

export async function signSessionOpen(session: ISession) {
  const expiresAt =
    typeof session.claims.expiresAt === 'number'
      ? session.claims.expiresAt
      : null;
  const { key, data } = await sessionOpenBinding(session, expiresAt);
  const signature = await crypto.subtle.sign('HMAC', key, data);
  return {
    expiresAt,
    signature: btoa(String.fromCharCode(...new Uint8Array(signature))),
  };
}

export async function verifySessionOpen(
  session: ISession,
  proof: IAggregateSessionOpenProof,
) {
  if (!/^[A-Za-z0-9+/]{43}=$/u.test(proof.signature)) return false;
  const { key, data } = await sessionOpenBinding(session, proof.expiresAt);
  const signature = Uint8Array.from(atob(proof.signature), char =>
    char.charCodeAt(0),
  );
  return crypto.subtle.verify('HMAC', key, signature, data);
}
