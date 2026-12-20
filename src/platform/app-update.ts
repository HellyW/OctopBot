import { Platform } from 'react-native';

import {
  evaluateUpdate,
  parseGitHubRelease,
  type AppRelease,
  type UpdateVerdict,
} from '@/core/update-check';
import { getAppVersion } from './app-version';

/**
 * Platform side of the update check: fetch the fork's GitHub releases and
 * pick the downloadable asset for this OS. The version logic itself is
 * pure (`src/core/update-check.ts`); Platform.OS stays in this wrapper.
 */

const RELEASES_URL = 'https://api.github.com/repos/HellyW/OctopBot/releases?per_page=10';

export async function checkForUpdate(acknowledgedTag: string | null): Promise<UpdateVerdict> {
  const response = await fetch(RELEASES_URL, {
    headers: { Accept: 'application/vnd.github+json' },
  });
  if (!response.ok) {
    throw new Error(`update check failed: ${response.status}`);
  }
  const body: unknown = await response.json();
  const releases = Array.isArray(body)
    ? body.map(parseGitHubRelease).filter((release): release is AppRelease => release !== null)
    : [];
  const { version, build } = getAppVersion();
  const buildNumber = build !== null && /^\d+$/.test(build) ? Number(build) : null;
  return evaluateUpdate({
    currentVersion: version,
    currentBuild: buildNumber,
    acknowledgedTag,
    releases,
  });
}

/** The asset to download on this OS, or the release page when none matches. */
export function downloadUrlFor(release: AppRelease): string {
  const extension = Platform.OS === 'ios' ? '.ipa' : Platform.OS === 'android' ? '.apk' : null;
  if (extension) {
    const asset = release.assets.find(candidate =>
      candidate.name.toLowerCase().endsWith(extension),
    );
    if (asset) {
      return asset.downloadUrl;
    }
  }
  return release.htmlUrl;
}
