export interface Preferences {
  userId: string;
  theme: 'light' | 'dark';
  weeklyDigest: boolean;
}

export interface Table<T> {
  find(id: string): Promise<T | undefined>;
  insert(row: T): Promise<void>;
}

export class PreferencesNotFoundError extends Error {
  constructor(readonly userId: string) {
    super(`No preferences for user ${userId}`);
  }
}

export class PreferencesStore {
  constructor(private readonly table: Table<Preferences>) {}

  async load(userId: string): Promise<Preferences> {
    const row = await this.table.find(userId);
    if (!row) throw new PreferencesNotFoundError(userId);
    return row;
  }

  async create(preferences: Preferences): Promise<Preferences> {
    await this.table.insert(preferences);
    return preferences;
  }
}
