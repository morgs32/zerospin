import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
} from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  linkSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { parseEnv } from 'node:util';

// Run from the example root. Only the verification key goes into Worker bindings.
const privatePath = '.example-signing.local.pem';
const envPath = '.env.local';
const saved = existsSync(envPath)
  ? parseEnv(readFileSync(envPath, 'utf8'))
  : {};
if (!existsSync(privatePath)) {
  if (saved.EXAMPLE_VERIFICATION_JWK) {
    throw new Error(
      'Restore the matching example signing key before starting the issuer.',
    );
  }
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const temporary = privatePath + '.' + process.pid + '.pem';
  writeFileSync(
    temporary,
    privateKey.export({ type: 'pkcs8', format: 'pem' }),
    { flag: 'wx', mode: 0o600 },
  );
  try {
    linkSync(temporary, privatePath);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  } finally {
    unlinkSync(temporary);
  }
}
const key = createPublicKey(createPrivateKey(readFileSync(privatePath))).export(
  { format: 'jwk' },
);
if (saved.EXAMPLE_VERIFICATION_JWK) {
  const existing = JSON.parse(saved.EXAMPLE_VERIFICATION_JWK);
  if (
    existing.kty !== key.kty ||
    existing.crv !== key.crv ||
    existing.x !== key.x ||
    existing.y !== key.y ||
    existing.d
  ) {
    throw new Error(
      'The example signing key and the configured Worker verification key differ.',
    );
  }
} else {
  appendFileSync(
    envPath,
    "\nEXAMPLE_VERIFICATION_JWK='" + JSON.stringify(key) + "'\n",
    { mode: 0o600 },
  );
}
