import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createApp } from './helpers';

describe('Request ids and error bodies', () => {
  let app: INestApplication;

  beforeAll(async () => ({ app } = await createApp()));
  afterAll(async () => app.close());

  it('echoes a valid X-Request-Id and adds it to error bodies', async () => {
    const res = await request(app.getHttpServer())
      .get('/v1/orders/nope')
      .set('X-Request-Id', 'merchant-req-0001')
      .expect(401);
    expect(res.headers['x-request-id']).toBe('merchant-req-0001');
    expect(res.body).toMatchObject({ statusCode: 401, request_id: 'merchant-req-0001' });
  });

  it('replaces an unsafe X-Request-Id with a generated one', async () => {
    const res = await request(app.getHttpServer()).get('/v1/health').set('X-Request-Id', 'bad id with spaces');
    expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('keeps malformed JSON a 400, not a 500', async () => {
    const res = await request(app.getHttpServer())
      .post('/v1/auth/login')
      .set('Content-Type', 'application/json')
      .send('{"email": ')
      .expect(400);
    expect(res.body.statusCode).toBe(400);
    expect(typeof res.body.request_id).toBe('string');
  });

  it('keeps an oversized body a 413, not a 500', async () => {
    await request(app.getHttpServer())
      .post('/v1/auth/login')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ email: 'a@b.test', password: 'x'.repeat(200_000) }))
      .expect(413);
  });
});
