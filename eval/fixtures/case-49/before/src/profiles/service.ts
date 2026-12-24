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
  constructor(private readonly store: ProfileStore) {}

  async publicProfile(id: string): Promise<Profile> {
    return this.store.load(id);
  }
}
