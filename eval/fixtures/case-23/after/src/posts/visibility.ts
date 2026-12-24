import type { Post, Viewer } from './types.js';

export function canView(post: Post, viewer: Viewer | null): boolean {
  if (viewer?.id === post.authorId) return true;
  if (post.status !== 'published') return false;
  if (post.audience !== 'followers') return true;
  return viewer?.follows.has(post.authorId) ?? false;
}
