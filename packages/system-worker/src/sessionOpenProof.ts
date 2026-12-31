import {
  canonicalSessionIdentity,
  sessionIdentity,
} from '@zerospin/core/identity/sameSessionIdentity';
import type { ISessionOpenProof } from '@zerospin/core/identity/SessionOpenProofSchema';
import { env } from 'cloudflare:workers';
import type * as Context from 'effect/Context';

import type { Initialized as AggregateSession } from './AggregateSessionApi/Initialized.js';
import { readDevelopmentHistory } from './developmentHistory.js';
import type { Initialized as ServiceSession } from './ServiceSessionApi/Initialized.js';

type ISession =
  | Context.Service.Shape<typeof AggregateSession>
  | Context.Service.Shape<typeof ServiceSession>;

// Each browser operation starts a separate RPC batch. Prove that this exact
// identity and lock completed open without retaining credentials or a decision.
async function sessionOpenBinding(session: ISession, expiresAt: number | null) {
  const { systemId } = session;
  const scope = [systemId, readDevelopmentHistory(systemId)?.id ?? null];
  const binding =
    'aggregateSessionLock' in session
      ? [
          'zerospin-aggregate-session-open-v1',
          ...scope,
          session.aggregateName,
          session.aggregateVersion,
          session.aggregateSessionLock,
          sessionIdentity(session.claims),
          session.claims.identityBindings,
        ]
      : [
          'zerospin-service-session-open-v1',
          ...scope,
          session.serviceName,
          session.serviceVersion,
          session.serviceSessionLock,
          session.claims.identity,
        ];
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
      ...binding,
      expiresAt,
      session.initializedThrough ?? null,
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
    ...(session.initializedThrough === undefined
      ? {}
      : { initializedThrough: session.initializedThrough }),
    signature: btoa(String.fromCharCode(...new Uint8Array(signature))),
  };
}

export async function verifySessionOpen(
  session: ISession,
  proof: ISessionOpenProof,
) {
  if (!/^[A-Za-z0-9+/]{43}=$/u.test(proof.signature)) return false;
  const { key, data } = await sessionOpenBinding(session, proof.expiresAt);
  const signature = Uint8Array.from(atob(proof.signature), char =>
    char.charCodeAt(0),
  );
  return crypto.subtle.verify('HMAC', key, signature, data);
}
