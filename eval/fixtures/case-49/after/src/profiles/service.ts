import { TtlCache } from '../cache/ttlCache.js';

const PROFILE_TTL = 10 * 60 * 1000;

export interface Profile {
  id: string;
  displayName: string;
  bio: string;
}

export interface ProfileStore {
  load(id: string): Promise<Profile>;
  save(profile: Profile): Promise<void>;
}

export class ProfileService {
  private readonly cache = new TtlCache<Profile>(5_000);

  constructor(private readonly store: ProfileStore) {}

  async publicProfile(id: string): Promise<Profile> {
    const cached = this.cache.get(id);
    if (cached) return cached;

    const profile = await this.store.load(id);
    this.cache.set(id, profile, PROFILE_TTL);
    return profile;
  }
}
