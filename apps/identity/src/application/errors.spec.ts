import {
  InvalidCredentialsError,
  InvalidRefreshTokenError,
  LoginThrottledError,
  RefreshTokenReusedError,
  SessionNotFoundError,
  UserAlreadyExistsError,
  UserNotFoundError,
} from './errors';

describe('application errors', () => {
  it.each([
    [
      'UserAlreadyExistsError',
      () => new UserAlreadyExistsError(),
      'An account with this email or CPF already exists.',
    ],
    ['InvalidCredentialsError', () => new InvalidCredentialsError(), 'Invalid email or password.'],
    [
      'LoginThrottledError',
      () => new LoginThrottledError(5_000),
      'Too many failed sign-in attempts. Wait before trying again.',
    ],
    [
      'InvalidRefreshTokenError',
      () => new InvalidRefreshTokenError(),
      'The refresh token is invalid or expired.',
    ],
    [
      'RefreshTokenReusedError',
      () => new RefreshTokenReusedError(),
      'The refresh token is invalid or expired.',
    ],
    ['UserNotFoundError', () => new UserNotFoundError(), 'User not found.'],
    ['SessionNotFoundError', () => new SessionNotFoundError(), 'Session not found.'],
  ])('NFR-G20: %s carries a stable name and message', (name, build: () => Error, message) => {
    const error = build();

    expect({ name: error.name, message: error.message }).toEqual({ name, message });
    expect(error).toBeInstanceOf(Error);
  });

  it('NFR-G20: a reused refresh token is reported as an invalid one', () => {
    expect(new RefreshTokenReusedError()).toBeInstanceOf(InvalidRefreshTokenError);
  });

  it('keeps the time to wait after too many failed sign-ins', () => {
    expect(new LoginThrottledError(5_000).retryAfterMs).toBe(5_000);
  });
});
