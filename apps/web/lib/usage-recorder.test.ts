// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const sent = vi.hoisted(() => [] as { id: string; [key: string]: unknown }[]);
vi.mock('./api', () => ({
  browserApi: { recordUsage: async (event: { id: string }) => void sent.push(event) },
}));

const noteId = (n: number) => `019b0000-0000-7000-8000-00000000000${n}`;

/** タブごとの状態を持つので、テストごとに読み込み直す（新しいタブで開いたのと同じ） */
const openTab = () => import('./usage-recorder');

/** マークアップを出して、その中の順番のリンクを返す */
function links(html: string): Element[] {
  document.body.innerHTML = html;
  return [...document.querySelectorAll('a')];
}
const result = (n: number) =>
  `<li data-usage-rank="${n}"><a href="/notes/${noteId(n)}">ノート</a></li>`;

beforeEach(() => {
  vi.resetModules();
  sent.length = 0;
  window.history.replaceState(null, '', '/');
});

describe('ヘッダーの検索', () => {
  const candidates = () =>
    links(
      `<ul data-usage-from="header_search">${result(1)}${result(2)}<li><a href="/tags/vpn">VPN</a></li></ul>`,
    ) as [Element, Element, Element];

  it('候補を続けて新しいタブで開いても、検索は 1 回だけ送り、開いた記事はどれも同じ検索に付ける', async () => {
    const tab = await openTab();
    const [first, second] = candidates();
    tab.headerSearchShown({ q: 'VPN', results: 2 });
    tab.noteLinkPressed(first, false);
    tab.noteLinkPressed(second, false);
    tab.headerSearchClosed();

    expect(sent).toMatchObject([
      { kind: 'search', place: 'header', q: 'VPN', results: 2 },
      { kind: 'search_open', noteId: noteId(1), rank: 1, searchId: sent[0]?.id },
      { kind: 'search_open', noteId: noteId(2), rank: 2, searchId: sent[0]?.id },
    ]);
  });

  it('候補を開かずに閉じたら、最後に候補を出した言葉だけを送る', async () => {
    const tab = await openTab();
    tab.headerSearchShown({ q: 'VP', results: 5 });
    tab.headerSearchShown({ q: 'VPN', results: 2 });
    tab.headerSearchClosed();
    expect(sent).toMatchObject([{ kind: 'search', q: 'VPN' }]);
    expect(sent).toHaveLength(1);
  });

  it('タグの候補へ移ったら送らない', async () => {
    const tab = await openTab();
    const [, , tag] = candidates();
    tab.headerSearchShown({ q: 'VPN', results: 2 });
    tab.noteLinkPressed(tag, true);
    tab.headerSearchClosed();
    expect(sent).toEqual([]);
  });
});

describe('検索のページ', () => {
  const press = (tab: Awaited<ReturnType<typeof openTab>>, n: number) =>
    tab.noteLinkPressed(links(result(n))[0] as Element, true);

  beforeEach(() => window.history.replaceState(null, '', '/search?q=VPN'));

  it('開いた記事を、出している結果の検索に付ける。結果を出し直しても検索は送り直さない', async () => {
    const tab = await openTab();
    tab.searchShown('q=VPN', 'VPN', 3);
    press(tab, 1);
    tab.searchShown('q=VPN', 'VPN', 3);
    press(tab, 2);
    expect(sent).toMatchObject([
      { kind: 'search', place: 'page', q: 'VPN', results: 3 },
      { kind: 'search_open', rank: 1, searchId: sent[0]?.id },
      { kind: 'search_open', rank: 2, searchId: sent[0]?.id },
    ]);
  });

  it('続きのページにじかに来たら、送っていない検索には付けない。先頭のページを出したら、検索として送る', async () => {
    const tab = await openTab();
    tab.searchShown('q=VPN', 'VPN', null);
    press(tab, 1);
    expect(sent).toEqual([]);
    tab.searchShown('q=VPN', 'VPN', 3);
    expect(sent).toMatchObject([{ kind: 'search', q: 'VPN' }]);
  });
});

describe('takeEntrance', () => {
  it('押したリンクのあった画面を、そのリンクの記事で 1 回だけ使う', async () => {
    window.history.replaceState(null, '', '/tags/api');
    const tab = await openTab();
    const [link] = links(`<a href="/notes/${noteId(1)}">ノート</a>`);
    tab.noteLinkPressed(link as Element, true);
    expect(tab.takeEntrance(`/notes/${noteId(1)}`)).toBe('tag');
    expect(tab.takeEntrance(`/notes/${noteId(1)}`)).toBe('other_page');
  });
});
