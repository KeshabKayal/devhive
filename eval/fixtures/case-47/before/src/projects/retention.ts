import type { User } from '../http/auth.js';
import type { ProjectService } from './service.js';

export async function archiveInactive(projects: ProjectService, system: User, projectIds: string[]): Promise<void> {
  for (const id of projectIds) await projects.archive(system, id);
}
