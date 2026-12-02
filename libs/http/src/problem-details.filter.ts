import { type ArgumentsHost, Catch, type ExceptionFilter, HttpException } from '@nestjs/common';
import { currentCorrelationId, type Logger } from '@mall/logger';
import type { Request, Response } from 'express';
import { PROBLEM_CONTENT_TYPE, type ProblemDetails, titleFor } from './problem-details';
import { ProblemException } from './problem-exception';
import { ValidationFailedException } from './validation';

export type ErrorMapper = (error: unknown) => HttpException | undefined;

const INTERNAL_ERROR_DETAIL = 'An unexpected error occurred.';

@Catch()
export class ProblemDetailsFilter implements ExceptionFilter {
  constructor(
    private readonly logger: Logger,
    private readonly mapError: ErrorMapper = () => undefined,
  ) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const request = http.getRequest<Request>();
    const response = http.getResponse<Response>();

    const mapped = this.mapError(exception) ?? exception;
    const problem = this.toProblem(mapped);
    problem.instance = request.path;
    const correlationId = currentCorrelationId();
    if (correlationId !== undefined) {
      problem.correlationId = correlationId;
    }

    if (mapped instanceof ProblemException) {
      response.set(mapped.headers);
      if (problem.status >= 500) {
        this.logger.warn(
          { status: problem.status, detail: mapped.detail, path: request.path },
          'request rejected',
        );
      }
    } else if (problem.status >= 500) {
      this.logger.error({ err: exception, path: request.path }, 'request failed');
    }

    response.status(problem.status).type(PROBLEM_CONTENT_TYPE).json(problem);
  }

  private toProblem(exception: unknown): ProblemDetails {
    if (exception instanceof ProblemException) {
      const status = exception.getStatus();
      return { type: 'about:blank', title: titleFor(status), status, detail: exception.detail };
    }
    if (exception instanceof HttpException) {
      return this.fromHttpException(exception);
    }

    const status = clientErrorStatusOf(exception);
    if (status !== undefined) {
      return { type: 'about:blank', title: titleFor(status), status };
    }

    return {
      type: 'about:blank',
      title: titleFor(500),
      status: 500,
      detail: INTERNAL_ERROR_DETAIL,
    };
  }

  private fromHttpException(exception: HttpException): ProblemDetails {
    const status = exception.getStatus();
    const problem: ProblemDetails = { type: 'about:blank', title: titleFor(status), status };

    if (status >= 500) {
      problem.detail = INTERNAL_ERROR_DETAIL;
      return problem;
    }

    const detail = detailOf(exception.getResponse());
    if (detail !== undefined) {
      problem.detail = detail;
    }
    if (exception instanceof ValidationFailedException) {
      problem.errors = exception.errors;
    }
    return problem;
  }
}

function detailOf(response: string | object): string | undefined {
  if (typeof response === 'string') {
    return response;
  }
  const message = (response as { message?: unknown }).message;
  if (typeof message === 'string') {
    return message;
  }
  if (Array.isArray(message)) {
    return message.filter((item) => typeof item === 'string').join('; ');
  }
  return undefined;
}

// Errors raised by Express middleware (malformed JSON, payload too large) carry their own status.
function clientErrorStatusOf(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null) {
    return undefined;
  }
  const status = (error as { status?: unknown }).status;
  return typeof status === 'number' && status >= 400 && status < 500 ? status : undefined;
}
