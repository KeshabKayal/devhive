import type { SessionStore } from '../sessions/store.js';
import type { PasswordHasher } from './passwords.js';

export interface Account {
  id: string;
  passwordHash: string;
}

export interface AccountRepository {
  get(id: string): Promise<Account>;
  setPasswordHash(id: string, hash: string): Promise<void>;
}

export class AccountService {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly hasher: PasswordHasher,
    private readonly sessions: SessionStore,
  ) {}

  async signIn(accountId: string, password: string): Promise<string | null> {
    const account = await this.accounts.get(accountId);
    if (!(await this.hasher.verify(password, account.passwordHash))) return null;
    return this.sessions.create(account.id);
  }

  async changePassword(accountId: string, current: string, next: string): Promise<string | null> {
    const account = await this.accounts.get(accountId);
    if (!(await this.hasher.verify(current, account.passwordHash))) return null;

    await this.accounts.setPasswordHash(account.id, await this.hasher.hash(next));
    this.sessions.clear(account.id);
    return this.sessions.create(account.id);
  }
}
