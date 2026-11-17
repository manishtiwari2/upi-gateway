import type { IncomingMessage, ServerResponse } from 'node:http';
import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { LoggerModule } from 'nestjs-pino';
import { maskUtr } from '../common/mask';
import { redactUrl } from '../common/redact-url';
import { requestIdFrom } from './request-id';

/**
 * Never in a log line: credentials, session tokens, cookies, signing secrets. Paths are matched by pino's
 * redaction (fast, no copying). UTRs are masked to their last 4 digits instead of removed.
 */
export const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-api-secret"]',
  'req.headers["webhook-signature"]',
  'req.headers["x-razorpay-signature"]',
  'req.headers["x-webhook-signature"]',
  'req.headers["x-verify"]',
  'res.headers["set-cookie"]',
  '*.password',
  '*.secret',
  '*.apiSecret',
  '*.token',
  '*.credentials',
  '*.utr',
  '*.customer_utr',
];

function censor(value: unknown, path: string[]): string {
  const last = path[path.length - 1];
  return last === 'utr' || last === 'customer_utr' ? maskUtr(String(value)) : '[REDACTED]';
}

/**
 * JSON logs through pino for the API and the worker. Every request gets an id (the caller's valid X-Request-Id,
 * or a new one), echoed in the X-Request-Id response header and on every log line of that request.
 * LOG_LEVEL overrides the level; tests are silent unless LOG_LEVEL is set.
 */
@Module({
  imports: [
    LoggerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        pinoHttp: {
          level: config.get<string>('LOG_LEVEL') ?? (config.get('NODE_ENV') === 'test' ? 'silent' : 'info'),
          genReqId: (req: IncomingMessage, res: ServerResponse) => {
            const id = requestIdFrom(req.headers['x-request-id']);
            res.setHeader('X-Request-Id', id);
            return id;
          },
          redact: { paths: REDACT_PATHS, censor },
          // Tokens in the path (invites, provider callbacks) and every query string are replaced; params and the
          // parsed query would repeat them, so they are left out.
          serializers: {
            req: (req: Record<string, unknown>) => {
              const { query: _query, params: _params, ...rest } = req;
              return { ...rest, url: redactUrl(typeof req.url === 'string' ? req.url : undefined) };
            },
          },
          customLogLevel: (_req: IncomingMessage, res: ServerResponse, error?: Error) =>
            error || res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info',
          // Health checks run every few seconds and say nothing new.
          autoLogging: { ignore: (req: IncomingMessage) => (req.url ?? '').startsWith('/v1/health') },
        },
      }),
    }),
  ],
})
export class LoggingModule {}
