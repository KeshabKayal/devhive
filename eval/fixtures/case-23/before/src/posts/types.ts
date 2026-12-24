export interface Post {
  authorId: string;
  status: 'draft' | 'published';
  audience: 'public' | 'followers';
}

export interface Viewer {
  id: string;
  follows: ReadonlySet<string>;
}
