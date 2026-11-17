import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';
import type { Request, Response } from 'express';
import { reportError } from '../observability/sentry';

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
    } else {
      status = HttpStatus.INTERNAL_SERVER_ERROR;
      body = { statusCode: status, message: 'Internal server error' };
      this.logger.error(exception instanceof Error ? (exception.stack ?? exception.message) : String(exception));
      reportError(exception);
    }

    if (request.id !== undefined) body.request_id = String(request.id);
    if (!response.headersSent) response.status(status).json(body);
  }
}
