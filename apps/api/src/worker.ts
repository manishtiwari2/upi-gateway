import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Logger as PinoLogger } from 'nestjs-pino';
import { WebhookWorkerRuntime } from './webhooks/delivery/webhook-worker.runtime';
import { initSentry } from './observability/sentry';
import { WorkerModule } from './worker.module';

/** Entrypoint of the webhook worker: no HTTP server. SIGTERM/SIGINT stop it gracefully (in-flight sends finish). */
async function bootstrap() {
  initSentry('worker');
  const app = await NestFactory.createApplicationContext(WorkerModule, { bufferLogs: true });
  app.useLogger(app.get(PinoLogger));
  app.enableShutdownHooks();
  await app.get(WebhookWorkerRuntime).start();
}

bootstrap().catch((error: Error) => {
  new Logger('Worker').error(`Webhook worker could not start: ${error.message}`);
  process.exit(1);
});
