import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { metrics } from '@opentelemetry/api';
import { afterEach, expect, it, vi } from 'vitest';
import { getMeter, setupMetrics } from './index.js';

afterEach(() => {
  metrics.disable();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

it('送り先があれば、プロセスの名前と計測を /v1/metrics に送る', async () => {
  let receive = (_: { url: string | undefined; body: string }) => {};
  const received = new Promise<{ url: string | undefined; body: string }>((resolve) => {
    receive = resolve;
  });
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    receive({ url: req.url, body: Buffer.concat(chunks).toString('latin1') });
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  vi.stubEnv('OTEL_EXPORTER_OTLP_ENDPOINT', `http://127.0.0.1:${port}`);
  // 送る間隔（30 秒）はテストが進める
  vi.useFakeTimers({ toFake: ['setInterval'] });

  setupMetrics('knowledge-api');
  getMeter().createCounter('test.count').add(1);
  vi.advanceTimersByTime(30_000);

  const { url, body } = await received;
  expect(url).toBe('/v1/metrics');
  expect(body).toContain('knowledge-api');
  expect(body).toContain('test.count');
  await new Promise((resolve) => server.close(resolve));
});

it('送り先がなければ、送る予定を作らない', () => {
  vi.stubEnv('OTEL_EXPORTER_OTLP_ENDPOINT', '');
  vi.useFakeTimers({ toFake: ['setInterval'] });
  setupMetrics('knowledge-api');
  getMeter().createCounter('test.count').add(1);
  expect(vi.getTimerCount()).toBe(0);
});
