import type { ISystemSpec } from '@zerospin/core/system/types';

// oxlint-disable-next-line eslint/no-restricted-imports -- Vite must bundle this source for Node configuration and the Workerd fixture.
import { getHostedReleases } from '../../../../packages/system-worker/src/hostedBundleManifest.ts';

export function makeHostedSelectionPins(spec: ISystemSpec) {
  return getHostedReleases(spec).map((release, index) => ({
    release,
    buildSha256: (index + 1).toString(16).repeat(64),
    installationId: `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
    versionId: `release-${index + 1}`,
    namespaceIds: { Repo: 'owner' },
  }));
}
