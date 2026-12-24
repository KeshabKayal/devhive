export interface Release {
  tag: string;
  publishedAt: Date;
  notes: string;
}

export interface ReleaseFeed {
  list(repository: string): Promise<Release[]>;
}

export async function publishedReleases(feed: ReleaseFeed, repository: string): Promise<Release[]> {
  const releases = await feed.list(repository);
  return [...releases].sort((a, b) => b.publishedAt.getTime() - a.publishedAt.getTime());
}

const VERSION_TAG = /^v(\d+)\.(\d+)\.\d+$/;

export function groupByMinor(releases: Release[]): Map<string, Release[]> {
  const groups = new Map<string, Release[]>();
  for (const release of releases) {
    const [, major, minor] = VERSION_TAG.exec(release.tag)!;
    const key = `${major}.${minor}`;
    const group = groups.get(key);
    if (group) group.push(release);
    else groups.set(key, [release]);
  }
  return groups;
}
