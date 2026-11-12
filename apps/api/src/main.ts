import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module';

async function bootstrap() {
  // rawBody: provider callbacks are verified against the exact bytes they sent.
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { rawBody: true });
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

  const docs = new DocumentBuilder().setTitle('UPI Gateway API').setVersion('0.1.0').build();
  SwaggerModule.setup('docs', app, SwaggerModule.createDocument(app, docs));

  await app.listen(Number(process.env.PORT ?? 4000));
}

void bootstrap();
