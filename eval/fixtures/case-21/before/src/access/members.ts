import { ROLE_RANK, type Role } from './roles.js';

export interface Member {
  id: string;
  name: string;
  role: Role;
}

export function byRole(members: Member[]): Member[] {
  return [...members].sort((a, b) => ROLE_RANK[a.role] - ROLE_RANK[b.role] || a.name.localeCompare(b.name));
}
