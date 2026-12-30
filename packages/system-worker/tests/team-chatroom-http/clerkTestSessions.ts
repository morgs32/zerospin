import { createHash, generateKeyPairSync, sign } from 'node:crypto';

/** Only the Team Chatroom HTTP fixture gets the verification key for these sessions. */
export function makeClerkTestSessions() {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
  });
  const origin = 'https://team-chatroom.zerospin.localhost';
  const issuer = 'clerk.team-chatroom.example';
  const publishableKey =
    'pk_live_' + Buffer.from(issuer + '$').toString('base64');
  const suffix = createHash('sha1')
    .update(publishableKey)
    .digest('base64url')
    .slice(0, 8);
  const now = Math.floor(Date.now() / 1000);
  function session(userId: string, expiresAt = now + 3600, suffixed = false) {
    const header = { alg: 'RS256', typ: 'JWT', kid: 'workerd-test' };
    const claims = {
      sub: userId,
      sid: 'sess_' + userId,
      iss: 'https://' + issuer,
      azp: origin,
      iat: now - 120,
      nbf: now - 120,
      exp: expiresAt,
    };
    const body = [header, claims]
      .map(value => Buffer.from(JSON.stringify(value)).toString('base64url'))
      .join('.');
    const token =
      body +
      '.' +
      sign('sha256', Buffer.from(body), privateKey).toString('base64url');
    const keySuffix = suffixed ? '_' + suffix : '';
    return `__session${keySuffix}=${token}; __client_uat${keySuffix}=${now - 125}`;
  }
  return {
    clerk: {
      VITE_CLERK_PUBLISHABLE_KEY: publishableKey,
      CLERK_SECRET_KEY: 'test-fixture-key',
      CLERK_JWT_KEY: publicKey
        .export({ type: 'spki', format: 'pem' })
        .toString(),
      CLERK_AUTHORIZED_PARTIES: origin,
    },
    sessions: {
      alice: session('user_alice', now + 3600, true),
      bob: session('user_bob'),
      expired: session('user_alice', now - 90),
    },
  };
}
