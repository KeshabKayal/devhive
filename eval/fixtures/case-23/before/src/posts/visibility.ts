import type { Post, Viewer } from './types.js';

export function canView(post: Post, viewer: Viewer | null): boolean {
  if (viewer !== null && viewer.id === post.authorId) {
    return true;
  } else {
    if (post.status === 'published') {
      if (post.audience === 'public') {
        return true;
      } else {
        return viewer !== null && viewer.follows.has(post.authorId);
      }
    }
    return false;
  }
}
