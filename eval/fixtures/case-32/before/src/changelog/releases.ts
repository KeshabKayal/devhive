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
