import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { WebhookWorkerRuntime } from './webhooks/delivery/webhook-worker.runtime';
import { WorkerModule } from './worker.module';

/** Entrypoint of the webhook worker: no HTTP server. SIGTERM/SIGINT stop it gracefully (in-flight sends finish). */
async function bootstrap() {
  const app = await NestFactory.createApplicationContext(WorkerModule);
  app.enableShutdownHooks();
  await app.get(WebhookWorkerRuntime).start();
}

bootstrap().catch((error: Error) => {
  new Logger('Worker').error(`Webhook worker could not start: ${error.message}`);
  process.exit(1);
});
