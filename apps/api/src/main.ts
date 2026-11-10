import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module';

async function bootstrap() {
  // rawBody: provider callbacks are verified against the exact bytes they sent.
  const app = await NestFactory.create(AppModule, { rawBody: true });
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
