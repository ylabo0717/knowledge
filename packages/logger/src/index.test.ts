import { afterEach, describe, expect, it, vi } from 'vitest';
import { getLogger, setupLogger } from './index.js';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('サーバーの本番環境', () => {
  it('1 件を 1 行の JSON で書き出す', () => {
    vi.stubEnv('NODE_ENV', 'production');
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    setupLogger();

    getLogger(['api']).info('ノート {noteId} を保存した', { noteId: 'n1' });

    expect(info).toHaveBeenCalledTimes(1);
    const line = JSON.parse(String(info.mock.calls[0]?.[0]));
    expect(line).toMatchObject({
      level: 'INFO',
      logger: 'api',
      message: 'ノート "n1" を保存した',
      properties: { noteId: 'n1' },
    });
  });

  it('debug は書き出さない', () => {
    vi.stubEnv('NODE_ENV', 'production');
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
    setupLogger();

    getLogger(['api']).debug('詳細');

    expect(debug).not.toHaveBeenCalled();
  });
});

describe('開発環境', () => {
  it('debug も書き出す', () => {
    vi.stubEnv('NODE_ENV', 'development');
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
    setupLogger();

    getLogger(['api']).debug('詳細');

    expect(debug).toHaveBeenCalledTimes(1);
    expect(String(debug.mock.calls[0]?.[0])).toContain('詳細');
  });
});

describe('ブラウザー', () => {
  it('値をオブジェクトのまま開発者ツールに渡す', () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubGlobal('window', {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    setupLogger();

    const detail = { status: 500 };
    getLogger(['web']).warn('API の呼び出しに失敗した {detail}', { detail });

    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]).toContain(detail);
  });
});

describe('エラーに入ったノートの本文や検索語', () => {
  /** エラーを 1 件書き、書き出された行を返す */
  function written(properties: Record<string, unknown>, message = '想定外のエラー') {
    vi.stubEnv('NODE_ENV', 'production');
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    setupLogger();
    getLogger(['api']).error(message, properties);
    return String(error.mock.calls[0]?.[0]);
  }

  /** DB の処理の失敗。drizzle-orm は SQL の値を文に続けて入れ、PostgreSQL は行の中身を文や detail に入れる */
  function queryFailure() {
    const cause = Object.assign(new Error('invalid input syntax: "極秘の検索語"'), {
      name: 'PostgresError',
      severity: 'ERROR',
      code: '22P02',
      detail: 'Failing row contains (極秘の本文).',
      table_name: 'notes',
      constraint_name: 'notes_title_check',
    });
    const query = 'insert into "notes" ("body") values ($1)';
    const params = ['極秘の本文\n    at 極秘の本文の 2 行目'];
    return Object.assign(new Error(`Failed query: ${query}\nparams: ${params}`, { cause }), {
      query,
      params,
    });
  }

  it('DB の処理の失敗は、SQL とコードと場所だけを残し、値を書かない', () => {
    const line = written({ error: queryFailure() });

    expect(line).not.toContain('極秘');
    expect(JSON.parse(line).properties.error).toMatchObject({
      message: 'Failed query: insert into "notes" ("body") values ($1)',
      stack: expect.stringContaining('index.test.ts'),
      cause: {
        name: 'PostgresError',
        code: '22P02',
        table_name: 'notes',
        constraint_name: 'notes_title_check',
      },
    });
  });

  it('文に埋め込んだエラーや、まとめたエラーの中の値も書かない', () => {
    const line = written(
      { error: new AggregateError([queryFailure()], 'まとめて失敗した') },
      '失敗した: {error}',
    );

    expect(line).not.toContain('極秘');
    expect(line).toContain('まとめて失敗した');
  });

  it('pg-boss が Error を広げて渡すオブジェクトの値も書かない', () => {
    const failure = queryFailure().cause as Error;
    const line = written({
      error: { ...failure, message: failure.message, stack: failure.stack, queue: 'search.embed' },
    });

    expect(line).not.toContain('極秘');
    expect(JSON.parse(line).properties.error).toMatchObject({
      code: '22P02',
      queue: 'search.embed',
      stack: expect.stringContaining('index.test.ts'),
    });
  });

  it.each([
    { when: '宛先を断られた', code: 'EENVELOPE', command: 'RCPT TO' },
    { when: '本文を送ったあとに断られた', code: 'EMESSAGE', command: 'DATA' },
  ])('$when メールの失敗は、宛先を書かず、コードを残す', ({ code, command }) => {
    const response = '550 5.7.1 <alice@example.com> rejected';
    const kept = { code, command, responseCode: 550, originalCode: 'ECONNRESET' };
    const line = written({
      error: Object.assign(new Error(`Message failed: ${response}`), {
        ...kept,
        response,
        rejected: ['alice@example.com'],
      }),
    });

    expect(line).not.toContain('alice');
    expect(JSON.parse(line).properties.error).toMatchObject(kept);
  });

  it('SMTP サーバーに送る前に宛先の形で断った失敗も、宛先を書かない', () => {
    const line = written({
      error: Object.assign(new Error('Invalid recipient "alice@example.com"'), {
        code: 'EENVELOPE',
        command: 'API',
      }),
    });

    expect(line).not.toContain('alice');
  });

  it('コードのない、アプリが包んだメールの失敗は、サーバーの返事を書かず、わけの名前を残す', () => {
    const response = '550 5.7.1 <alice@example.com> rejected';
    const cause = Object.assign(new Error(response), { code: 'EENVELOPE', response });
    const line = written({
      error: Object.assign(new Error('メールをサーバーに渡せませんでした', { cause }), {
        reason: 'refused',
        response,
      }),
    });

    expect(line).not.toContain('alice');
    expect(JSON.parse(line).properties.error).toMatchObject({
      message: 'SMTP refused',
      cause: { message: 'SMTP EENVELOPE' },
    });
  });

  it('値を持たないエラーは、文・コード・原因をそのまま残す', () => {
    const cause = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:5432'), {
      code: 'ECONNREFUSED',
    });
    const line = written({ error: new TypeError('fetch failed', { cause }) });

    expect(JSON.parse(line).properties.error).toMatchObject({
      name: 'TypeError',
      message: 'fetch failed',
      cause: { message: 'connect ECONNREFUSED 127.0.0.1:5432', code: 'ECONNREFUSED' },
    });
  });

  it('原因が輪になっていても書き出せる', () => {
    const error = new Error('輪');
    error.cause = error;

    expect(written({ error })).toContain('輪');
  });
});

it('何度設定し直しても 1 件は 1 回だけ書き出す', () => {
  vi.stubEnv('NODE_ENV', 'production');
  const info = vi.spyOn(console, 'info').mockImplementation(() => {});
  setupLogger();
  setupLogger();

  getLogger(['worker']).info('起動した');

  expect(info).toHaveBeenCalledTimes(1);
});

it('Date.now() を呼べない Next.js の事前描画中でも書き出せる', () => {
  vi.stubEnv('NODE_ENV', 'production');
  vi.spyOn(Date, 'now').mockImplementation(() => {
    throw new Error('Next.js encountered the unstable value `Date.now()` while prerendering');
  });
  const info = vi.spyOn(console, 'info').mockImplementation(() => {});
  setupLogger();

  getLogger(['web']).info('サーバーで描画');

  expect(info).toHaveBeenCalledTimes(1);
});

it('ブラウザーでは時刻を壁時計（Date.now()）から取る', () => {
  // スリープ中に止まる単調時計に引きずられないこと
  const now = new Date(2030, 0, 2, 3, 4, 5, 678).getTime();
  vi.spyOn(Date, 'now').mockReturnValue(now);
  vi.stubGlobal('window', {});
  const info = vi.spyOn(console, 'info').mockImplementation(() => {});
  setupLogger();

  getLogger(['web']).info('時刻');

  expect(String(info.mock.calls[0]?.[0])).toContain('03:04:05.678');
});
