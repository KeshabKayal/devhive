import type { Preferences, PreferencesStore } from './store.js';

export async function getOrCreate(store: PreferencesStore, userId: string): Promise<Preferences> {
  const existing = await store.load(userId);
  return existing ?? store.create({ userId, theme: 'light', weeklyDigest: true });
}
