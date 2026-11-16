import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { RequestMethod, type INestApplication } from '@nestjs/common';
import { GUARDS_METADATA, METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { ModulesContainer } from '@nestjs/core';
import request from 'supertest';
import { ApiKeyGuard } from '../src/orders/api-key.guard';
import { createApp } from './helpers';

type OpenApiDoc = {
  openapi: string;
  paths: Record<string, Record<string, unknown>>;
  webhooks?: Record<string, unknown>;
};

/** `orders`, `:ref/cancel` -> `/v1/orders/{ref}/cancel` */
function toOpenApiPath(...parts: string[]): string {
  const segments = ['v1', ...parts].flatMap((part) => part.split('/')).filter(Boolean);
  return '/' + segments.map((segment) => segment.replace(/^:(\w+)$/, '{$1}')).join('/');
}

function asList(value: unknown): string[] {
  if (value === undefined) return ['/'];
  return Array.isArray(value) ? (value as string[]) : [value as string];
}

/**
 * Every `method path` in the running Nest app whose controller or handler carries ApiKeyGuard.
 * Read from the app's own metadata, so a new merchant API route is found without editing this test.
 */
function apiKeyRoutes(app: INestApplication): string[] {
  const routes = new Set<string>();
  for (const module of app.get(ModulesContainer).values()) {
    for (const wrapper of module.controllers.values()) {
      const controller = wrapper.metatype as { prototype: Record<string, unknown> } | null;
      if (!controller) continue;
      const classGuards = (Reflect.getMetadata(GUARDS_METADATA, controller) as unknown[] | undefined) ?? [];
      const bases = asList(Reflect.getMetadata(PATH_METADATA, controller));

      for (const name of Object.getOwnPropertyNames(controller.prototype)) {
        const handler = controller.prototype[name];
        if (name === 'constructor' || typeof handler !== 'function') continue;
        const method = Reflect.getMetadata(METHOD_METADATA, handler) as RequestMethod | undefined;
        if (method === undefined) continue;
        const guards = [...classGuards, ...((Reflect.getMetadata(GUARDS_METADATA, handler) as unknown[]) ?? [])];
        if (!guards.includes(ApiKeyGuard)) continue;

        for (const base of bases) {
          for (const path of asList(Reflect.getMetadata(PATH_METADATA, handler))) {
            routes.add(`${RequestMethod[method].toLowerCase()} ${toOpenApiPath(base, path)}`);
          }
        }
      }
    }
  }
  return [...routes].sort();
}

/**
 * Validates with @redocly/openapi-core in a plain Node child process: the package is ESM only and uses
 * import.meta, which Jest's CommonJS transform cannot load. Returns the error-level problems.
 */
function redoclyErrors(document: OpenApiDoc): string[] {
  const script = `
    const { createConfig, lintFromString } = await import(process.env.REDOCLY_CORE_URL);
    let source = '';
    for await (const chunk of process.stdin) source += chunk;
    const config = await createConfig({
      extends: ['minimal'],
      rules: { struct: 'error', 'no-unresolved-refs': 'error' },
    });
    const problems = await lintFromString({ source, absoluteRef: 'openapi.json', config });
    const errors = problems
      .filter((problem) => problem.severity === 'error')
      .map((problem) => problem.ruleId + ': ' + problem.message + ' at ' + (problem.location?.[0]?.pointer ?? '?'));
    process.stdout.write(JSON.stringify(errors));
  `;
  const output = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
    input: JSON.stringify(document),
    env: { ...process.env, REDOCLY_CORE_URL: pathToFileURL(require.resolve('@redocly/openapi-core')).href },
    encoding: 'utf8',
  });
  return JSON.parse(output) as string[];
}

describe('OpenAPI document', () => {
  let app: INestApplication;
  let document: OpenApiDoc;

  beforeAll(async () => {
    ({ app } = await createApp());
    const res = await request(app.getHttpServer()).get('/v1/openapi.json').expect(200);
    document = res.body as OpenApiDoc;
  });

  afterAll(async () => {
    await app.close();
  });

  it('is served publicly as OpenAPI 3.1', () => {
    expect(document.openapi).toBe('3.1.0');
    expect(Object.keys(document.webhooks ?? {})).toContain('order.paid');
  });

  it('is a valid OpenAPI 3.1 document', () => {
    expect(redoclyErrors(document)).toEqual([]);
  }, 60_000);

  it('documents every route guarded by ApiKeyGuard, and nothing else', () => {
    const routes = apiKeyRoutes(app);
    // A guard against the discovery itself breaking: today there are 7 merchant API routes.
    expect(routes.length).toBeGreaterThanOrEqual(7);

    const documented = Object.entries(document.paths)
      .flatMap(([path, operations]) => Object.keys(operations).map((method) => `${method} ${path}`))
      .sort();
    expect(documented).toEqual(routes);
  });
});
