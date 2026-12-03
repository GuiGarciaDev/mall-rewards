import { loginAttemptStoreContract } from './contracts/login-attempt-store.contract';
import { refreshSessionStoreContract } from './contracts/refresh-session-store.contract';
import { userRepositoryContract } from './contracts/user-repository.contract';
import {
  InMemoryLoginAttemptStore,
  InMemoryRefreshSessionStore,
  InMemoryUserRepository,
} from './fakes';

describe('InMemoryUserRepository', () => {
  userRepositoryContract(() => Promise.resolve(new InMemoryUserRepository()));
});

describe('InMemoryRefreshSessionStore', () => {
  refreshSessionStoreContract(() => Promise.resolve(new InMemoryRefreshSessionStore()));
});

describe('InMemoryLoginAttemptStore', () => {
  loginAttemptStoreContract(() => Promise.resolve(new InMemoryLoginAttemptStore()));
});
