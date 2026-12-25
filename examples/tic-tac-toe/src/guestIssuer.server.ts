import { createPrivateKey, createPublicKey } from 'node:crypto';
import { readFile } from 'node:fs/promises';

import { SignJWT } from 'jose';

import {
  gameAudience,
  guestIssuer,
  renewalAudience,
  verifyGuestToken,
} from './guestClaims';

const guestCookie = '__Host-game-guest';
const noStore = { 'Cache-Control': 'no-store' };

export async function issueGuestToken(request: Request) {
  if (request.headers.get('Sec-Fetch-Site') === 'cross-site') {
    return new Response(null, { status: 403 });
  }
  if (!request.headers.get('content-type')?.startsWith('application/json')) {
    return new Response(null, { status: 415 });
  }
  const input: unknown = await request.json().catch(() => undefined);
  if (
    !input ||
    typeof input !== 'object' ||
    !('userId' in input) ||
    (input.userId !== null && typeof input.userId !== 'string')
  ) {
    return new Response(null, { status: 400 });
  }
  const pem =
    process.env.TIC_TAC_TOE_SIGNING_KEY ??
    (await readFile('.example-signing.local.pem', 'utf8'));
  const key = createPrivateKey(pem);
  const cookie = request.headers
    .get('Cookie')
    ?.split(';')
    .map(part => part.trim())
    .find(part => part.startsWith(guestCookie + '='))
    ?.slice(guestCookie.length + 1);
  const headers = new Headers(noStore);
  let userId: string;
  const newGuest =
    'newGuest' in input && input.newGuest === true && input.userId === null;
  if (cookie && !newGuest) {
    try {
      const renewal = await verifyGuestToken(
        cookie,
        createPublicKey(key).export({ format: 'jwk' }),
        renewalAudience,
      );
      userId = renewal.userId;
    } catch {
      return new Response('Guest credential expired or invalid.', {
        status: 401,
        headers,
      });
    }
  } else if (input.userId === null) {
    userId = crypto.randomUUID();
    const credential = await new SignJWT({})
      .setProtectedHeader({ alg: 'ES256' })
      .setIssuer(guestIssuer)
      .setAudience(renewalAudience)
      .setSubject(userId)
      .setIssuedAt()
      .setExpirationTime('180d')
      .sign(key);
    headers.set(
      'Set-Cookie',
      guestCookie +
        '=' +
        credential +
        '; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=15552000',
    );
  } else {
    return new Response('The guest credential is missing.', {
      status: 401,
      headers,
    });
  }
  if (input.userId !== null && input.userId !== userId) {
    return new Response('A different guest owns this credential.', {
      status: 403,
      headers,
    });
  }
  const token = await new SignJWT({})
    .setProtectedHeader({ alg: 'ES256' })
    .setIssuer(guestIssuer)
    .setAudience(gameAudience)
    .setSubject(userId)
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(key);
  return Response.json({ userId, token }, { headers });
}
