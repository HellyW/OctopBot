/**
 * In-app update check against the fork's GitHub releases. Pure TypeScript:
 * tag parsing, version comparison and release selection; the platform
 * wrapper (`src/platform/app-update.ts`) does the fetch and picks the
 * asset for the running OS.
 *
 * Two tag families exist: semver tags (`v1.0.0-alpha.12`) compared against
 * the installed marketing version, and daily tags (`daily-20261218`,
 * optionally `-r<run>` for a same-day rebuild). The release workflow
 * stamps the native build number with its run number, and the `-r<run>`
 * suffix is that same run number, so an installed build number identifies
 * exactly which daily release is installed: build >= the latest tag's run
 * means already latest, no acknowledgement needed. The acknowledged tag
 * (persisted by the caller when the user downloads or dismisses in-app)
 * remains as a fallback for builds without a usable build number.
 */

export interface ReleaseAsset {
  name: string;
  downloadUrl: string;
}

export interface AppRelease {
  tag: string;
  name: string;
  publishedAt: string;
  htmlUrl: string;
  prerelease: boolean;
  draft: boolean;
  assets: ReleaseAsset[];
}

export type ReleaseTag =
  | { kind: 'daily'; date: string; rerun: number }
  | { kind: 'semver'; version: string }
  | { kind: 'other' };

export function parseReleaseTag(tag: string): ReleaseTag {
  const daily = /^daily-(\d{8})(?:-r(\d+))?$/.exec(tag.trim());
  if (daily) {
    return { kind: 'daily', date: daily[1] ?? '', rerun: Number(daily[2] ?? 0) };
  }
  const semver = /^v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/.exec(tag.trim());
  if (semver) {
    return { kind: 'semver', version: semver[1] ?? '' };
  }
  return { kind: 'other' };
}

interface SemverParts {
  core: [number, number, number];
  prerelease: string[];
}

function parseSemver(version: string): SemverParts | null {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+.*)?$/.exec(version.trim());
  if (!match) {
    return null;
  }
  return {
    core: [Number(match[1]), Number(match[2]), Number(match[3])],
    prerelease: match[4] ? match[4].split('.') : [],
  };
}

/** Semver ordering: negative when a < b, 0 when equal, positive when a > b. */
export function compareVersions(a: string, b: string): number {
  const left = parseSemver(a);
  const right = parseSemver(b);
  if (!left || !right) {
    return a.localeCompare(b);
  }
  for (let i = 0; i < 3; i += 1) {
    const diff = (left.core[i] ?? 0) - (right.core[i] ?? 0);
    if (diff !== 0) {
      return diff;
    }
  }
  // A release outranks any of its prereleases: 1.0.0 > 1.0.0-alpha.11.
  if (left.prerelease.length === 0 && right.prerelease.length > 0) {
    return 1;
  }
  if (left.prerelease.length > 0 && right.prerelease.length === 0) {
    return -1;
  }
  const length = Math.max(left.prerelease.length, right.prerelease.length);
  for (let i = 0; i < length; i += 1) {
    const l = left.prerelease[i];
    const r = right.prerelease[i];
    if (l === undefined) {
      return -1;
    }
    if (r === undefined) {
      return 1;
    }
    const lNum = /^\d+$/.test(l) ? Number(l) : null;
    const rNum = /^\d+$/.test(r) ? Number(r) : null;
    if (lNum !== null && rNum !== null) {
      if (lNum !== rNum) {
        return lNum - rNum;
      }
    } else if (l !== r) {
      return l < r ? -1 : 1;
    }
  }
  return 0;
}

/** Orders two daily tags; non-daily tags sort below daily ones. */
export function compareDailyTags(a: string, b: string): number {
  const left = parseReleaseTag(a);
  const right = parseReleaseTag(b);
  if (left.kind !== 'daily' && right.kind !== 'daily') {
    return 0;
  }
  if (left.kind !== 'daily') {
    return -1;
  }
  if (right.kind !== 'daily') {
    return 1;
  }
  if (left.date !== right.date) {
    return left.date < right.date ? -1 : 1;
  }
  return left.rerun - right.rerun;
}

/** The newest published (non-draft) release, daily tags preferred by date. */
export function selectLatestRelease(releases: readonly AppRelease[]): AppRelease | null {
  const published = releases.filter(release => !release.draft);
  if (published.length === 0) {
    return null;
  }
  return (
    [...published].sort((a, b) => {
      const byDaily = compareDailyTags(b.tag, a.tag);
      if (byDaily !== 0) {
        return byDaily;
      }
      return b.publishedAt.localeCompare(a.publishedAt);
    })[0] ?? null
  );
}

export type UpdateVerdict =
  | { status: 'update'; release: AppRelease }
  | { status: 'latest'; release: AppRelease }
  | { status: 'none' };

export function evaluateUpdate(input: {
  currentVersion: string;
  /**
   * Installed native build number. Daily releases stamp it with the
   * release workflow's run number — the same number as the tag's
   * `-r<run>` suffix — so it identifies the installed daily release.
   */
  currentBuild?: number | null;
  /** Last daily tag the user already downloaded or dismissed, if any. */
  acknowledgedTag: string | null;
  releases: readonly AppRelease[];
}): UpdateVerdict {
  const latest = selectLatestRelease(input.releases);
  if (!latest) {
    return { status: 'none' };
  }
  const tag = parseReleaseTag(latest.tag);
  if (tag.kind === 'semver') {
    return compareVersions(tag.version, input.currentVersion) > 0
      ? { status: 'update', release: latest }
      : { status: 'latest', release: latest };
  }
  if (tag.kind === 'daily') {
    if (input.acknowledgedTag && compareDailyTags(latest.tag, input.acknowledgedTag) <= 0) {
      return { status: 'latest', release: latest };
    }
    const build = input.currentBuild ?? null;
    if (build !== null && Number.isFinite(build) && build > 0) {
      if (tag.rerun > 0) {
        // The tag suffix is the release run number, which is also the
        // build number stamped into that release's binaries. Run numbers
        // only grow, so build >= rerun means this release (or a newer
        // one) is already installed — however it was installed.
        return build >= tag.rerun
          ? { status: 'latest', release: latest }
          : { status: 'update', release: latest };
      }
      // A plain daily tag (first release of its day) carries no run
      // number. Its run is newer than every `-r<run>` release before it,
      // so an installed build above all listed rerun numbers can only be
      // that plain release itself (or a later build not yet listed).
      const maxRerun = input.releases.reduce((max, release) => {
        const parsed = parseReleaseTag(release.tag);
        return parsed.kind === 'daily' ? Math.max(max, parsed.rerun) : max;
      }, 0);
      if (build > maxRerun) {
        return { status: 'latest', release: latest };
      }
    }
    return { status: 'update', release: latest };
  }
  return { status: 'latest', release: latest };
}

/** Normalises one GitHub releases API entry; null for malformed entries. */
export function parseGitHubRelease(entry: unknown): AppRelease | null {
  if (typeof entry !== 'object' || entry === null) {
    return null;
  }
  const record = entry as Record<string, unknown>;
  const tag = typeof record.tag_name === 'string' ? record.tag_name : null;
  const htmlUrl = typeof record.html_url === 'string' ? record.html_url : null;
  if (!tag || !htmlUrl) {
    return null;
  }
  const assets: ReleaseAsset[] = [];
  if (Array.isArray(record.assets)) {
    for (const asset of record.assets) {
      if (typeof asset !== 'object' || asset === null) {
        continue;
      }
      const assetRecord = asset as Record<string, unknown>;
      if (
        typeof assetRecord.name === 'string' &&
        typeof assetRecord.browser_download_url === 'string'
      ) {
        assets.push({ name: assetRecord.name, downloadUrl: assetRecord.browser_download_url });
      }
    }
  }
  return {
    tag,
    name: typeof record.name === 'string' && record.name.length > 0 ? record.name : tag,
    publishedAt: typeof record.published_at === 'string' ? record.published_at : '',
    htmlUrl,
    prerelease: record.prerelease === true,
    draft: record.draft === true,
    assets,
  };
}
