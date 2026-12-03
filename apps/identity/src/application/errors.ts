export class UserAlreadyExistsError extends Error {
  constructor() {
    super('An account with this email or CPF already exists.');
    this.name = 'UserAlreadyExistsError';
  }
}

export class ConcurrentUpdateError extends Error {
  constructor(userId: string) {
    super(`User ${userId} was changed by another operation.`);
    this.name = 'ConcurrentUpdateError';
  }
}

export class InvalidCredentialsError extends Error {
  constructor() {
    super('Invalid email or password.');
    this.name = 'InvalidCredentialsError';
  }
}

export class InvalidRefreshTokenError extends Error {
  constructor(message = 'The refresh token is invalid or expired.') {
    super(message);
    this.name = new.target.name;
  }
}

export class RefreshTokenReusedError extends InvalidRefreshTokenError {}

export class UserNotFoundError extends Error {
  constructor() {
    super('User not found.');
    this.name = 'UserNotFoundError';
  }
}

export class SessionNotFoundError extends Error {
  constructor() {
    super('Session not found.');
    this.name = 'SessionNotFoundError';
  }
}
