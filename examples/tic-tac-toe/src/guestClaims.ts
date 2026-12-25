import { prefixId } from '@zerospin/sdk/browser';
import { importJWK, jwtVerify, type JWK } from 'jose';

import { gameModel } from './gameModel';

export const guestIssuer = 'tic-tac-toe';
export const gameAudience = 'game-actor';
export const renewalAudience = 'guest-renewal';

export async function verifyGuestToken(
  token: string,
  publicJwk: JWK,
  audience: string,
) {
  const key = await importJWK(publicJwk, 'ES256');
  const { payload } = await jwtVerify(token, key, {
    algorithms: ['ES256'],
    issuer: guestIssuer,
    audience,
    requiredClaims: ['sub', 'exp'],
  });
  if (!payload.sub || !/^[a-f0-9-]{36}$/.test(payload.sub)) {
    throw new Error('Invalid guest subject.');
  }
  if (typeof payload.exp !== 'number') throw new Error('Missing guest expiry.');
  return { userId: payload.sub, expiresAt: payload.exp * 1000 };
}

export async function authenticateGameGuest(
  token: string,
  publicJwk: JWK,
  aggregateId: string,
) {
  const { userId, expiresAt } = await verifyGuestToken(
    token,
    publicJwk,
    gameAudience,
  );
  const [owner, gameId, ...extra] = aggregateId.split('.');
  if (
    owner !== userId ||
    !gameId ||
    !/^[a-f0-9-]{36}$/.test(gameId) ||
    extra.length
  ) {
    throw new Error('The game belongs to another guest.');
  }
  return {
    userId,
    aggregateId,
    expiresAt,
    instanceId: prefixId(gameModel, gameId),
  };
}
