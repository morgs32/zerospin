import { hash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

export function tarballIntegrity(bytes) {
  return 'sha512-' + hash('sha512', bytes, 'base64');
}

export async function registryState(
  registry,
  version,
  { name, integrity: expected },
) {
  const url = new URL(name.replace('/', '%2f'), registry);
  const response = await fetch(url, {
    headers: { Accept: 'application/json', 'Cache-Control': 'no-cache' },
    signal: AbortSignal.timeout(30_000),
  });
  if (response.status === 404) return { name, tags: {} };
  if (!response.ok) {
    throw new Error(`Cannot read ${url}: HTTP ${response.status}.`);
  }
  const metadata = await response.json();
  const published = metadata.versions[version];
  if (published && published.dist?.integrity !== expected) {
    throw new Error(
      `Registry integrity mismatch for ${name}@${version}. Prepare a fresh group version.`,
    );
  }
  return { name, dist: published?.dist, tags: metadata['dist-tags'] };
}

// Allow 15 minutes of propagation waits after publication or tag updates.
async function waitForPropagation(attempt, details) {
  if (attempt === 30) {
    throw new Error('Registry readback timed out: ' + details);
  }
  console.log('Waiting for npm propagation: ' + details);
  await delay(30_000);
}

export async function publishedGroup(
  registry,
  version,
  packages,
  confirmAlpha = false,
) {
  for (let attempt = 0; ; attempt++) {
    const members = await Promise.all(
      packages.map(pkg => registryState(registry, version, pkg)),
    );
    const pending = members.filter(
      member => !member.dist || (confirmAlpha && member.tags.alpha !== version),
    );
    if (!pending.length) return members;
    const details = pending
      .map(({ name, dist, tags }) =>
        dist
          ? `${name}@alpha resolves to ${tags.alpha ?? 'no version'}, expected ${version}`
          : name + '@' + version + ' is missing',
      )
      .join(', ');
    await waitForPropagation(attempt, details);
  }
}

// npm can advertise the version before it serves the corresponding bytes.
async function checkTarball(label, dist) {
  if (!dist) return 'is missing';
  if (!dist.tarball) return 'has no tarball URL';
  const url = new URL(dist.tarball);
  let response;
  let bytes;
  try {
    response = await fetch(url, {
      headers: { 'Cache-Control': 'no-cache' },
      signal: AbortSignal.timeout(30_000),
    });
    if (response.ok) bytes = await response.bytes();
  } catch (error) {
    return 'tarball download failed: ' + error.message;
  }

  const { status } = response;
  if ([404, 408, 429].includes(status) || status >= 500) {
    return `tarball returned HTTP ${status}`;
  }
  if (!response.ok) {
    throw new Error(`Cannot download ${label}: HTTP ${status}.`);
  }
  if (tarballIntegrity(bytes) !== dist.integrity) {
    throw new Error(`Downloaded tarball integrity mismatch for ${label}.`);
  }
}

export async function waitForTarballs(registry, version, packages) {
  await Promise.all(
    packages.map(async pkg => {
      const label = `${pkg.name}@${version}`;
      for (let attempt = 0; ; attempt++) {
        const { dist } = await registryState(registry, version, pkg);
        const pending = await checkTarball(label, dist);
        if (!pending) return;
        await waitForPropagation(attempt, `${label} ${pending}`);
      }
    }),
  );
}
