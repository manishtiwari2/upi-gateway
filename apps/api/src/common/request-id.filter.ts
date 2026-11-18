import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';
import type { Request, Response } from 'express';
import { requestIdFrom } from '../logging/request-id';
import { reportError } from '../observability/sentry';
import { describeErrorSafely } from './mask';

/** Errors from Express and body-parser (malformed JSON, body too large) carry their own 4xx status. */
interface HttpError {
  statusCode: number;
  message: string;
  expose?: boolean;
}

function isHttpError(value: unknown): value is HttpError {
  const candidate = value as Partial<HttpError> | null;
  return (
    !!candidate &&
    typeof candidate.statusCode === 'number' &&
    candidate.statusCode >= 400 &&
    candidate.statusCode < 600 &&
    typeof candidate.message === 'string'
  );
}

/**
 * Keeps every error body exactly as before and only ADDS `request_id`, so a merchant can quote it and support
 * can find the log lines. Unknown errors stay a plain 500 without details (the error itself is logged).
 */
@Catch()
export class RequestIdExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger('Exceptions');

  catch(exception: unknown, host: ArgumentsHost): void {
    if (host.getType() !== 'http') throw exception;
    const http = host.switchToHttp();
    const request = http.getRequest<Request & { id?: string | number }>();
    const response = http.getResponse<Response>();

    let status: number;
    let body: Record<string, unknown>;
    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const answer = exception.getResponse();
      body = typeof answer === 'string' ? { statusCode: status, message: answer } : { ...answer };
    } else if (isHttpError(exception)) {
      // Same as Nest's default filter: a malformed or oversized body stays a 4xx, never a 500 to retry.
      status = exception.statusCode;
      body = { statusCode: status, message: exception.expose === false ? 'Bad request' : exception.message };
    } else {
      status = HttpStatus.INTERNAL_SERVER_ERROR;
      body = { statusCode: status, message: 'Internal server error' };
      // A safe one-line description; the full error (scrubbed) goes to Sentry.
      this.logger.error(`Unhandled error: ${describeErrorSafely(exception)}`);
      reportError(exception);
    }

    // Body-parser errors (malformed JSON, too large) happen before the logger middleware gives the request an id.
    const id = request.id ?? requestIdFrom(request.headers['x-request-id']);
    body.request_id = String(id);
    if (response.headersSent) return;
    if (request.id === undefined) response.setHeader('X-Request-Id', id);
    response.status(status).json(body);
  }
}
