import { AsyncLocalStorage } from 'node:async_hooks';
import { MemoryApiTokenRepository, MemoryUserRepository } from '@knowledge/adapters';
import { contract } from '@knowledge/contract';
import type { TokenScope } from '@knowledge/core';
import { setupLogger } from '@knowledge/logger';
import { recordMetrics } from '@knowledge/metrics/testing';
import { implement, ORPCError, type Router } from '@orpc/server';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RequestContext } from './context.js';
import { mcpEndpoint } from './mcp.js';
import { type RequestLogEnv, requestLog } from './request-log.js';

let lines: { properties: Record<string, unknown> }[];
let recorded: ReturnType<typeof recordMetrics>;

beforeEach(() => {
  vi.stubEnv('NODE_ENV', 'production');
  lines = [];
  for (const method of ['info', 'warn', 'error'] as const) {
    vi.spyOn(console, method).mockImplementation((line) => {
      lines.push(JSON.parse(String(line)));
    });
  }
  setupLogger({ contextLocalStorage: new AsyncLocalStorage() });
  recorded = recordMetrics();
});

afterEach(async () => {
  await recorded.stop();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

/** 手続きを hang で止められる /mcp */
function setup(scopes: TokenScope[] = ['notes:write']) {
  const users = new MemoryUserRepository();
  const tokens = new MemoryApiTokenRepository(users);
  tokens.insert({
    secret: 'secret-token',
    userId: users.insert({ handle: 'alice', displayName: 'alice', role: 'member' }),
    scopes,
    expiresAt: null,
    revokedAt: null,
  });
  const router = {
    tags: {
      list: implement(contract.tags.list).handler(({ input }) => {
        if (input.author === 'missing')
          throw new ORPCError('USER_NOT_FOUND', { message: '非公開の文' });
        if (input.author === 'broken') throw new Error('非公開の文');
        if (input.author === 'hang') return new Promise<never>(() => {});
        return { tags: [] };
      }),
      follow: implement(contract.tags.follow).handler(() => {
        throw new ORPCError('FORBIDDEN');
      }),
    },
  } as unknown as Router<typeof contract, RequestContext>;
  const mcp = mcpEndpoint(router, {
    tokens,
    clock: { now: () => new Date('2027-01-01T10:00:00+09:00') },
    webOrigin: 'https://knowledge.example.com',
    readImage: async () => null,
  });
  const app = new Hono<RequestLogEnv>();
  app.use('*', requestLog());
  app.all('/mcp', (c) => mcp(c.req.raw));
  const send = (method: string, params: object | undefined, id: number | undefined = 1) =>
    app.request('/mcp', {
      method: 'POST',
      headers: {
        authorization: 'Bearer secret-token',
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
    });
  return {
    send,
    call: (name: string, args: object) => send('tools/call', { name, arguments: args }),
  };
}

/** ツールの記録の行だけ */
const calls = () => lines.map(({ properties }) => properties).filter((line) => 'tool' in line);

describe('MCP のツールの記録', () => {
  it('呼ぶたびに 1 行、ツールの名前・結果・時間・応答の大きさを書き、要求の記録と同じ ID を付ける', async () => {
    const res = await setup().call('list_tags', { author: 'alice' });
    const [, data = ''] = (await res.text()).split('data: ');
    const { result } = JSON.parse(data) as { result: { content: { text: string }[] } };

    expect(calls()).toEqual([
      {
        requestId: res.headers.get('x-request-id'),
        tool: 'list_tags',
        outcome: 'OK',
        ms: expect.any(Number),
        bytes: Buffer.byteLength(result.content[0]?.text ?? ''),
      },
    ]);
  });

  it.each([
    { name: '断られた', tool: 'list_tags', args: { author: 'missing' }, outcome: 'USER_NOT_FOUND' },
    {
      name: '想定外に失敗した',
      tool: 'list_tags',
      args: { author: 'broken' },
      outcome: 'INTERNAL_SERVER_ERROR',
    },
    {
      name: '権限がない',
      tool: 'change_tag_follow',
      args: { action: 'follow', tag: '秘密' },
      outcome: 'FORBIDDEN',
    },
    {
      name: '引数の形が違う',
      tool: 'get_note',
      args: { id: 1, 秘密: '秘密' },
      outcome: 'INVALID_REQUEST',
    },
  ])('HTTP では 200 でも、$name なら失敗として数える', async ({ tool, args, outcome }) => {
    const res = await setup().call(tool, args);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('"isError":true');

    expect(calls()).toMatchObject([{ tool, outcome }]);
    expect(await recorded.read('mcp.server.operation.duration')).toEqual([
      {
        attributes: {
          'mcp.method.name': 'tools/call',
          'gen_ai.tool.name': tool,
          'error.type': outcome,
        },
        value: 1,
      },
    ]);
    expect(JSON.stringify(calls())).not.toMatch(/秘密|非公開|missing|broken/);
  });

  it('成功は、失敗の種類を付けずに数える', async () => {
    const s = setup();
    await (await s.call('list_tags', {})).text();
    await (await s.call('list_tags', {})).text();
    expect(await recorded.read('mcp.server.operation.duration')).toEqual([
      {
        attributes: { 'mcp.method.name': 'tools/call', 'gen_ai.tool.name': 'list_tags' },
        value: 2,
      },
    ]);
  });

  it.each(['secret-tool', '__proto__', { secret: 1 }, undefined])(
    'ないツールの名前（%j）は書かない',
    async (name) => {
      const res = await setup().send('tools/call', { name, arguments: {} });
      await res.text();
      expect(calls()).toMatchObject([{ tool: 'unknown', outcome: 'INVALID_REQUEST' }]);
      expect(JSON.stringify(lines)).not.toContain('secret-tool');
    },
  );

  it('待ちきれずに切られたら、結果が出る前でも記録する', async () => {
    const res = await setup().call('list_tags', { author: 'hang' });
    await res.body?.cancel();
    expect(calls()).toMatchObject([
      { tool: 'list_tags', outcome: 'CANCELLED', requestId: res.headers.get('x-request-id') },
    ]);
  });

  it('params のない要求でも、ツールを呼ぶ要求として記録する', async () => {
    await (await setup().send('tools/call', undefined)).text();
    expect(calls()).toMatchObject([{ tool: 'unknown', outcome: 'INVALID_REQUEST' }]);
  });

  it('ツールを呼ばない要求は記録しない', async () => {
    await (await setup().send('tools/list', {})).text();
    expect(calls()).toEqual([]);
  });
});
