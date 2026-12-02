import { HttpException } from '@nestjs/common';

export interface ProblemExceptionOptions {
  headers?: Readonly<Record<string, string>>;
}

/**
 * An error whose detail is safe to show to the client whatever its status, such as a 503 that
 * explains which dependency is unavailable. Other 5xx errors keep their detail hidden.
 */
export class ProblemException extends HttpException {
  readonly headers: Readonly<Record<string, string>>;

  constructor(
    status: number,
    readonly detail: string,
    options: ProblemExceptionOptions = {},
  ) {
    super(detail, status);
    this.headers = options.headers ?? {};
  }
}
