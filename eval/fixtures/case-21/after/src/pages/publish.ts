import type { Member } from '../access/members.js';
import { ROLE_RANK } from '../access/roles.js';
import { HttpError } from '../http/errors.js';

export interface PageStore {
  publish(pageId: string, memberId: string): Promise<void>;
}

export async function publishPage(pages: PageStore, member: Member, pageId: string): Promise<void> {
  if (ROLE_RANK[member.role] < ROLE_RANK.editor) {
    throw new HttpError(403, 'You cannot publish this page');
  }
  await pages.publish(pageId, member.id);
}
