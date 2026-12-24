export const ROLE_RANK = {
  owner: 0,
  admin: 1,
  editor: 2,
  contributor: 3,
  viewer: 4,
} as const;

export type Role = keyof typeof ROLE_RANK;
