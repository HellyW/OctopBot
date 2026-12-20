import {
  compareDailyTags,
  compareVersions,
  evaluateUpdate,
  parseGitHubRelease,
  parseReleaseTag,
  selectLatestRelease,
  type AppRelease,
} from '../update-check';

function release(tag: string, publishedAt = '2026-12-18T00:00:00Z'): AppRelease {
  return {
    tag,
    name: tag,
    publishedAt,
    htmlUrl: `https://example.invalid/releases/${tag}`,
    prerelease: true,
    draft: false,
    assets: [{ name: 'octopbot.ipa', downloadUrl: 'https://example.invalid/app.ipa' }],
  };
}

describe('compareVersions', () => {
  it('orders core versions numerically', () => {
    expect(compareVersions('1.0.0', '0.9.9')).toBeGreaterThan(0);
    expect(compareVersions('1.2.0', '1.10.0')).toBeLessThan(0);
    expect(compareVersions('1.0.0', '1.0.0')).toBe(0);
  });

  it('orders prereleases below the release and by number', () => {
    expect(compareVersions('1.0.0-alpha.11', '1.0.0')).toBeLessThan(0);
    expect(compareVersions('1.0.0-alpha.12', '1.0.0-alpha.11')).toBeGreaterThan(0);
    expect(compareVersions('1.0.0-alpha.2', '1.0.0-alpha.11')).toBeLessThan(0);
    expect(compareVersions('1.0.0-beta.1', '1.0.0-alpha.99')).toBeGreaterThan(0);
  });
});

describe('parseReleaseTag / compareDailyTags', () => {
  it('recognises daily, semver and other tags', () => {
    expect(parseReleaseTag('daily-20261218')).toEqual({
      kind: 'daily',
      date: '20261218',
      rerun: 0,
    });
    expect(parseReleaseTag('daily-20261218-r8')).toEqual({
      kind: 'daily',
      date: '20261218',
      rerun: 8,
    });
    expect(parseReleaseTag('v1.0.0-alpha.12')).toEqual({
      kind: 'semver',
      version: '1.0.0-alpha.12',
    });
    expect(parseReleaseTag('nightly')).toEqual({ kind: 'other' });
  });

  it('orders daily tags by date then rerun', () => {
    expect(compareDailyTags('daily-20261219', 'daily-20261218')).toBeGreaterThan(0);
    expect(compareDailyTags('daily-20261218-r8', 'daily-20261218')).toBeGreaterThan(0);
    expect(compareDailyTags('daily-20261218', 'daily-20261218')).toBe(0);
  });
});

describe('evaluateUpdate', () => {
  it('prompts for an unacknowledged daily and not after acknowledgement', () => {
    const releases = [release('daily-20261218'), release('daily-20261217')];
    expect(
      evaluateUpdate({ currentVersion: '1.0.0-alpha.11', acknowledgedTag: null, releases }).status,
    ).toBe('update');
    expect(
      evaluateUpdate({
        currentVersion: '1.0.0-alpha.11',
        acknowledgedTag: 'daily-20261218',
        releases,
      }).status,
    ).toBe('latest');
    expect(
      evaluateUpdate({
        currentVersion: '1.0.0-alpha.11',
        acknowledgedTag: 'daily-20261217',
        releases,
      }).status,
    ).toBe('update');
  });

  it('does not prompt when the installed build is the latest daily run', () => {
    // Build number = release workflow run number = the tag's -r suffix.
    // Installed outside the app (no acknowledgement) must still read latest.
    const releases = [release('daily-20261220-r34'), release('daily-20261220-r33')];
    expect(
      evaluateUpdate({
        currentVersion: '1.0.0-alpha.47',
        currentBuild: 34,
        acknowledgedTag: null,
        releases,
      }).status,
    ).toBe('latest');
    expect(
      evaluateUpdate({
        currentVersion: '1.0.0-alpha.47',
        currentBuild: 35,
        acknowledgedTag: null,
        releases,
      }).status,
    ).toBe('latest');
    expect(
      evaluateUpdate({
        currentVersion: '1.0.0-alpha.47',
        currentBuild: 33,
        acknowledgedTag: null,
        releases,
      }).status,
    ).toBe('update');
  });

  it('handles a plain daily tag (first release of the day) by build number', () => {
    const releases = [release('daily-20261221'), release('daily-20261220-r34')];
    // Installed yesterday's last rerun: the plain tag is newer.
    expect(
      evaluateUpdate({
        currentVersion: '1.0.0-alpha.47',
        currentBuild: 34,
        acknowledgedTag: null,
        releases,
      }).status,
    ).toBe('update');
    // Installed the plain release itself (its run is above every rerun).
    expect(
      evaluateUpdate({
        currentVersion: '1.0.0-alpha.47',
        currentBuild: 35,
        acknowledgedTag: null,
        releases,
      }).status,
    ).toBe('latest');
    // No usable build number: acknowledgement fallback still applies.
    expect(
      evaluateUpdate({
        currentVersion: '1.0.0-alpha.47',
        currentBuild: null,
        acknowledgedTag: 'daily-20261221',
        releases,
      }).status,
    ).toBe('latest');
  });

  it('compares semver tags against the installed version', () => {
    expect(
      evaluateUpdate({
        currentVersion: '1.0.0-alpha.11',
        acknowledgedTag: null,
        releases: [release('v1.0.0-alpha.12')],
      }).status,
    ).toBe('update');
    expect(
      evaluateUpdate({
        currentVersion: '1.0.0-alpha.11',
        acknowledgedTag: null,
        releases: [release('v1.0.0-alpha.11')],
      }).status,
    ).toBe('latest');
  });

  it('reports none without published releases and ignores drafts', () => {
    expect(
      evaluateUpdate({ currentVersion: '1.0.0', acknowledgedTag: null, releases: [] }),
    ).toEqual({
      status: 'none',
    });
    const draft = { ...release('daily-20261219'), draft: true };
    expect(selectLatestRelease([draft, release('daily-20261218')])?.tag).toBe('daily-20261218');
  });
});

describe('parseGitHubRelease', () => {
  it('normalises an API entry and rejects malformed ones', () => {
    const parsed = parseGitHubRelease({
      tag_name: 'daily-20261218',
      name: 'Daily 2026-12-18',
      published_at: '2026-12-18T01:00:00Z',
      html_url: 'https://example.invalid/r',
      prerelease: true,
      draft: false,
      assets: [
        { name: 'a.ipa', browser_download_url: 'https://example.invalid/a.ipa' },
        { name: 'broken' },
      ],
    });
    expect(parsed?.tag).toBe('daily-20261218');
    expect(parsed?.assets).toHaveLength(1);
    expect(parseGitHubRelease(null)).toBeNull();
    expect(parseGitHubRelease({ name: 'x' })).toBeNull();
  });
});
