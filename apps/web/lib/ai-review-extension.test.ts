import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * 拡張の service worker（public/ai-review/extension/background.js）を、ブラウザーの代わりにつないで動かす。
 * 本物のブラウザーでしか分からないこと（許しの確認、枠、ほかの拡張）は、Chromium で動かして確かめた
 */
const site = 'https://knowledge.example.com';
const page = { id: 'own', frameId: 0, tab: { id: 1 }, origin: site };
type Listener = (...given: never[]) => unknown;

/** 知らせを 1 つ受ける口 */
const event = () => {
  const listeners: Listener[] = [];
  return {
    addListener: (listener: Listener) => listeners.push(listener),
    emit: (...given: unknown[]) => listeners.map((listener) => listener(...(given as never[]))),
  };
};

/** ブラウザーの代わり。連携プログラムは host で答える（null なら、起動できずに切れる） */
function browser(host: (message: unknown) => unknown, error = '') {
  const granted = new Set<string>();
  const scripts = new Map<string, { matches: string[] }>();
  const injected: unknown[] = [];
  const asked: unknown[] = [];
  const events = { installed: event(), added: event(), removed: event(), message: event() };
  const runtime: Record<string, unknown> = {
    id: 'own',
    onInstalled: events.installed,
    onMessage: events.message,
    connectNative(name: string) {
      const [onMessage, onDisconnect] = [event(), event()];
      return {
        onMessage,
        onDisconnect,
        postMessage(message: unknown) {
          asked.push([name, message]);
          const answer = host(message);
          if (answer !== null) return onMessage.emit(answer);
          runtime.lastError = { message: error };
          onDisconnect.emit();
        },
        disconnect: () => asked.push('切った'),
      };
    },
  };
  vi.stubGlobal('chrome', {
    runtime,
    permissions: {
      onAdded: events.added,
      onRemoved: events.removed,
      getAll: async () => ({ origins: [...granted] }),
      contains: async ({ origins }: { origins: string[] }) =>
        origins.every((origin) => granted.has(origin)),
    },
    scripting: {
      getRegisteredContentScripts: async () => [...scripts.values()],
      unregisterContentScripts: async () => scripts.clear(),
      registerContentScripts: async ([script]: [{ id: string; matches: string[] }]) => {
        if (scripts.has(script.id)) throw new Error('Duplicate script ID');
        scripts.set(script.id, script);
      },
      executeScript: async (given: unknown) => injected.push(given),
    },
    tabs: { query: async () => [{ id: 7 }] },
    storage: { local: { get: async () => ({ preferred: 'codex' }) } },
  });
  return {
    events,
    asked,
    injected,
    /** content.js を入れるサイト */
    matches: () => [...scripts.values()].map(({ matches }) => matches),
    allow(...origins: string[]) {
      granted.clear();
      for (const origin of origins) granted.add(origin);
    },
    ask: (ask: unknown, sender: object = page) =>
      new Promise((reply) => events.message.emit(ask, sender, reply)),
  };
}
const load = async () => {
  vi.resetModules();
  const script = '../public/ai-review/extension/background.js';
  await import(script);
};

const answers = { ok: true, agents: [{ agent: 'codex', installed: true }] };
let chrome: ReturnType<typeof browser>;
beforeEach(async () => {
  chrome = browser(() => answers);
  chrome.allow(`${site}/*`);
  await load();
});

describe('頼みの中継', () => {
  it('連携プログラムには、ブラウザーが付けたオリジンと頼みだけを渡し、答えを待って切る', async () => {
    const ask = { type: 'review', reviewId: 'r1', secret: 's1' };
    expect(await chrome.ask(ask)).toEqual(answers);
    expect(chrome.asked).toEqual([
      ['knowledge.ai_review', { protocol: 1, origin: site, ask }],
      '切った',
    ]);
  });

  it('CLI の一覧には、拡張の画面で選んだ AI を添える', async () => {
    expect(await chrome.ask({ type: 'agents' })).toEqual({ ...answers, preferred: 'codex' });
  });

  it('使えるかを聞かれただけなら、連携プログラムを起動しない', async () => {
    expect(await chrome.ask({ type: 'hello' })).toEqual({ ok: true, protocol: 1 });
    expect(chrome.asked).toEqual([]);
  });

  it.each([
    ['枠の中', { ...page, frameId: 1 }],
    ['許していないサイト', { ...page, origin: 'https://evil.example' }],
  ])('%s からの頼みは、連携プログラムに渡さない', async (_, sender) => {
    expect(await chrome.ask({ type: 'agents' }, sender)).toEqual({
      ok: false,
      trouble: 'origin_refused',
    });
    expect(chrome.asked).toEqual([]);
  });

  it('使うのをやめたあとは、開いたままのページからの頼みも断る', async () => {
    chrome.allow();
    expect(await chrome.ask({ type: 'agents' })).toEqual({ ok: false, trouble: 'origin_refused' });
  });

  it.each([
    // Chromium が実際に出した文
    ['host_missing', 'Specified native messaging host not found.'],
    ['host_missing', 'Access to the specified native messaging host is forbidden.'],
    ['host_failed', 'Native host has exited.'],
  ])('連携プログラムが答えずに切れたら %s を返す（%s）', async (trouble, error) => {
    chrome = browser(() => null, error);
    chrome.allow(`${site}/*`);
    await load();
    expect(await chrome.ask({ type: 'agents' })).toEqual({ ok: false, trouble });
  });
});

describe('content.js を入れるサイト', () => {
  it('入れたばかりでは、どのサイトにも入れない', async () => {
    chrome.allow();
    chrome.events.installed.emit();
    await settled();
    expect(chrome.matches()).toEqual([]);
  });

  it('許したサイトにだけ入れ、開いているページにもすぐに入れる。やめたら外す', async () => {
    const other = 'https://another.example.com/*';
    // 拡張を更新した知らせと、許した知らせが続けて届く
    chrome.events.installed.emit();
    chrome.allow(`${site}/*`, other);
    await Promise.all(chrome.events.added.emit({ origins: [other] }));
    await settled();
    expect(chrome.matches()).toEqual([[`${site}/*`, other]]);
    expect(chrome.injected).toEqual([{ target: { tabId: 7 }, files: ['content.js'] }]);
    chrome.allow(`${site}/*`);
    chrome.events.removed.emit({ origins: [other] });
    await settled();
    expect(chrome.matches()).toEqual([[`${site}/*`]]);
    chrome.allow();
    chrome.events.removed.emit({ origins: [`${site}/*`] });
    await settled();
    expect(chrome.matches()).toEqual([]);
  });
});

/** 待っている約束が、すべて済むまで */
const settled = () => new Promise((resolve) => setImmediate(resolve));
