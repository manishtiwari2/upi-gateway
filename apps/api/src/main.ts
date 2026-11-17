import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module';
import { initSentry } from './observability/sentry';

async function bootstrap() {
  initSentry('api');
  // rawBody: provider callbacks are verified against the exact bytes they sent.
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { rawBody: true, bufferLogs: true });
  app.useLogger(app.get(Logger));
  // How many reverse proxies sit in front of this API (0 = none). Only then is X-Forwarded-For believed, so
  // per-address limits and "your sessions" see the real visitor, not the dashboard server that called us.
  const trustProxy = Number(process.env.TRUST_PROXY ?? 0);
  if (trustProxy > 0) app.set('trust proxy', trustProxy);
  app.setGlobalPrefix('v1');
  app.enableShutdownHooks();
  // Only our own web app (dashboard + /pay page) may call the API from a browser.
  app.enableCors({
    origin: process.env.PUBLIC_WEB_URL ?? 'http://localhost:3000',
    methods: ['GET', 'POST', 'PATCH', 'DELETE'],
  });

  await app.listen(Number(process.env.PORT ?? 4000));
}

void bootstrap();
