import type { Preferences } from '../preferences/store.js';

export function digestRecipients(all: Preferences[]): string[] {
  return all.filter((preferences) => preferences.weeklyDigest).map((preferences) => preferences.userId);
}
