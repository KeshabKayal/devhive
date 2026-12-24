import type { User } from '../http/auth.js';
import { HttpError } from '../http/errors.js';

export interface ProjectStore {
  isMember(projectId: string, userId: string): Promise<boolean>;
  rename(projectId: string, name: string): Promise<void>;
  archive(projectId: string, archivedBy: string): Promise<void>;
}

export class ProjectService {
  constructor(private readonly store: ProjectStore) {}

  async rename(actor: User, projectId: string, name: string): Promise<void> {
    if (!(await this.store.isMember(projectId, actor.id))) throw new HttpError(404, 'Project not found');
    await this.store.rename(projectId, name);
  }

  async archive(actor: User, projectId: string): Promise<void> {
    await this.store.archive(projectId, actor.id);
  }
}
