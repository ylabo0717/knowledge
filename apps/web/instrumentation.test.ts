import { afterEach, expect, it, vi } from 'vitest';
import { onRequestError, register } from './instrumentation';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it('描画に失敗したら、経路の型だけを添えて 1 行の JSON で書く', async () => {
  vi.stubEnv('NODE_ENV', 'production');
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  register();

  await onRequestError(
    Object.assign(new Error('fetch failed'), { digest: '123' }),
    { path: '/search?q=secret', method: 'GET', headers: { cookie: 'secret' } },
    {
      routerKind: 'App Router',
      routePath: '/search',
      routeType: 'render',
      revalidateReason: undefined,
    },
  );

  expect(logged).toHaveBeenCalledTimes(1);
  const line = String(logged.mock.calls[0]?.[0]);
  expect(JSON.parse(line)).toMatchObject({
    level: 'ERROR',
    logger: 'web.request',
    properties: {
      method: 'GET',
      route: '/search',
      type: 'render',
      digest: '123',
      error: { message: 'fetch failed' },
    },
  });
  expect(line).not.toContain('secret');
});
