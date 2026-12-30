// @vitest-environment jsdom

import { ORPCError } from '@orpc/client';
import { act, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WithMessages } from '../i18n/testing';
import type { FeedItem, NoteSummary } from '../lib/api';

/** 送った要求を覚え、テストが決めたときに返す偽の API */
const api = vi.hoisted(() => ({
  sent: [] as string[],
  /** まだ返していない要求。hold が true の間だけためる */
  hold: false,
  release: () => {},
  error: null as Error | null,
  counted: 0,
}));
vi.mock('next/navigation', () => ({ usePathname: () => '/', useRouter: () => ({}) }));
vi.mock('../lib/api', () => {
  const write =
    (name: string, muted: boolean) =>
    async ({ id }: { id: string }) => {
      api.sent.push(`${name} ${id}`);
      if (api.hold)
        await new Promise<void>((resolve) => {
          api.release = resolve;
        });
      if (api.error) throw api.error;
      return { muted };
    };
  return {
    browserApi: {
      notes: { mute: write('mute', true), unmute: write('unmute', false) },
      notifications: {
        count: async () => {
          api.counted++;
          return { unseen: 0, followed: false };
        },
      },
    },
  };
});

import { sendNoteMute } from '../lib/note-mutes';
import { READING_KEY, recordRead } from '../lib/reading-marks';
import { FeedRows } from './feed-rows';
import { HomeNoteItem } from './home-note-item';

const viewerId = 'u-me';
/** ミュートの状態は画面（タブ）に 1 つなので、テストごとに別のノートにする */
let serial = 0;
const noteOf = (overrides: Partial<NoteSummary> = {}): NoteSummary => ({
  id: `n-${++serial}`,
  published: true,
  title: '点検の手順',
  number: 1,
  tags: ['手順'],
  emoji: null,
  aiGenerated: false,
  author: { id: 'u-bob', handle: 'bob', displayName: 'Bob', disabled: false },
  visibility: 'public',
  status: 'normal',
  createdByType: 'human',
  lastEditedByType: 'human',
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  likeCount: 0,
  commentCount: 0,
  ...overrides,
});

let root: Root;
const render = (children: React.ReactNode) =>
  act(async () =>
    root.render(
      <WithMessages>
        <ul>{children}</ul>
      </WithMessages>,
    ),
  );
const show = (note: NoteSummary, more: Partial<ComponentProps<typeof HomeNoteItem>> = {}) =>
  render(<HomeNoteItem note={note} bookmarked={false} viewerId={viewerId} {...more} />);

const cards = () => [...(document.querySelector('ul')?.children ?? [])];
/** 名前（読み上げの名前）が name のボタン */
const buttons = (name: string) =>
  [...document.querySelectorAll('button')].filter((b) => b.textContent === name);
const press = (name: string, at = 0) =>
  act(async () => {
    const button = buttons(name)[at];
    if (button === undefined) throw new Error(`「${name}」のボタンがない`);
    button.focus();
    button.click();
  });
/** カードの先頭に置く、ミュートの知らせ */
const status = () => document.querySelector('[role=status]')?.textContent;
const alert = () => document.querySelector('[role=alert]');
const titleLink = () => document.querySelector<HTMLAnchorElement>('a[href^="/notes/"]');
const mute = '「点検の手順」をミュート';

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  Object.assign(api, { sent: [], hold: false, release: () => {}, error: null, counted: 0 });
  root = createRoot(document.body);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

describe('トップの一覧のカードのミュート', () => {
  it('押すとカードが知らせの 1 行に替わり、「元に戻す」でカードに戻る。フォーカスはついていく', async () => {
    const note = noteOf();
    await show(note);
    expect(status()).toBe('');
    await press(mute);
    expect(status()).toBe('「点検の手順」をミュートしました');
    expect(titleLink()).toBeNull();
    expect(document.activeElement).toBe(buttons('元に戻す')[0]);

    await press('元に戻す');
    expect(status()).toBe('ミュートを解除しました');
    expect(titleLink()?.textContent).toBe('点検の手順');
    expect(document.activeElement).toBe(titleLink());
    expect(api.sent).toEqual([`mute ${note.id}`, `unmute ${note.id}`]);
    // 通知も除かれるので、ベルの数も数え直す
    expect(api.counted).toBe(2);
  });

  it('API が答えるまでカードは残し、続けて押しても 1 回だけ送る', async () => {
    const note = noteOf();
    api.hold = true;
    await show(note);
    await press(mute);
    await press(mute);
    expect(titleLink()).not.toBeNull();
    await act(async () => api.release());
    expect(titleLink()).toBeNull();
    expect(api.sent).toEqual([`mute ${note.id}`]);
  });

  it('待っている間にほかの所へ移ったフォーカスは動かさない', async () => {
    api.hold = true;
    await render([
      <HomeNoteItem key="a" note={noteOf()} viewerId={viewerId} />,
      <li key="b">
        <button type="button">ほか</button>
      </li>,
    ]);
    await press(mute);
    buttons('ほか')[0]?.focus();
    await act(async () => api.release());
    expect(status()).toContain('ミュートしました');
    expect(document.activeElement).toBe(buttons('ほか')[0]);
  });

  it('送れなければカードを残して、わけと直し方を出す。押し直せばミュートできる', async () => {
    api.error = new TypeError('Failed to fetch');
    await show(noteOf());
    await press(mute);
    expect(titleLink()).not.toBeNull();
    expect(alert()?.textContent).toBe(
      'ミュートできませんでした。通信状況を確認して、もう一度押してください。',
    );
    api.error = null;
    await press(mute);
    expect(alert()).toBeNull();
    expect(status()).toBe('「点検の手順」をミュートしました');
  });

  it('ログインが切れていれば、ログインし直すリンクを出す', async () => {
    api.error = new ORPCError('UNAUTHORIZED', { status: 401, message: 'ログインしていない' });
    await show(noteOf());
    await press(mute);
    expect(alert()?.querySelector('a')?.getAttribute('href')).toMatch(/^\/login/);
  });

  it('元に戻せなければ、知らせの行を残してわけを出す', async () => {
    await show(noteOf());
    await press(mute);
    api.error = new TypeError('Failed to fetch');
    await press('元に戻す');
    expect(status()).toBe('「点検の手順」をミュートしました');
    expect(alert()?.textContent).toBe(
      'ミュートを解除できませんでした。通信状況を確認して、もう一度押してください。',
    );
  });

  it('自分のノート、まだ公開していないノートと、だれが見ているか分からないときは、ミュートのボタンを出さない', async () => {
    const mine = noteOf({ author: { ...noteOf().author, id: viewerId } });
    for (const [note, viewer] of [
      [mine, viewerId],
      [noteOf({ published: false }), viewerId],
      [noteOf(), null],
    ] as const) {
      await show(note, { viewerId: viewer });
      expect(titleLink()).not.toBeNull();
      expect(buttons(mute)).toEqual([]);
    }
  });

  it('題のないノートは「無題」と呼ぶ', async () => {
    await show(noteOf({ title: '' }));
    await press('「無題」をミュート');
    expect(status()).toBe('「無題」をミュートしました');
  });

  it('ほかの画面で変えたミュートに、描いたままのカードもそろう（フォーカスは動かさない）', async () => {
    const note = noteOf();
    await sendNoteMute(note.id, true);
    await show(note);
    expect(status()).toBe('「点検の手順」をミュートしました');
    expect(document.activeElement).toBe(document.body);
    await act(async () => {
      await sendNoteMute(note.id, false);
    });
    expect(titleLink()).not.toBeNull();
    expect(document.activeElement).toBe(document.body);
  });

  it('ほかのカードから同じノートをミュートしたら、前に出したできなかったわけは消す', async () => {
    const note = noteOf();
    api.error = new TypeError('Failed to fetch');
    await show(note);
    await press(mute);
    expect(alert()).not.toBeNull();
    api.error = null;
    await act(async () => {
      await sendNoteMute(note.id, true);
    });
    expect(alert()).toBeNull();
  });
});

describe('フィードに同じノートが何度も並ぶとき', () => {
  const item = (note: NoteSummary, seq: number): FeedItem => ({
    seq,
    kind: 'update',
    firstPost: false,
    at: '2026-12-01T00:00:00.000Z',
    revision: seq,
    publishedRevision: 9,
    authorType: 'human',
    note,
    excerpt: null,
  });

  it('改題後の初回掲載は当時の題と現在のタイトルを分け、各版の変更点へ進める', async () => {
    const note = noteOf({ title: '締切変更' });
    await render(
      <FeedRows
        items={[{ ...item(note, 1), kind: 'new' }]}
        initialView="timeline"
        bookmarked={null}
        readable={{ [note.id]: { 1: '介護休暇' } }}
        viewerId={viewerId}
      />,
    );
    expect(cards()[0]?.textContent).toContain('フィードに載ったときのタイトル「介護休暇」');
    expect(cards()[0]?.textContent).toContain('現在のタイトル');
    for (const number of [1, 9])
      expect(
        cards()[0]?.querySelector(`a[href="/notes/${note.id}/revisions/${number}"]`),
      ).not.toBeNull();
  });

  it('フォロー中の改訂から対象版の変更点を開ける', async () => {
    const note = noteOf();
    await show(note, { followed: { author: true, tags: [] }, followedRevision: 2 });
    expect(cards()[0]?.querySelector('a a')).toBeNull();
    expect(
      cards()[0]?.querySelector(`a[href="/notes/${note.id}/revisions/2"]`)?.textContent,
    ).toContain('改訂');
  });

  it('1 枚でミュートすると、同じノートのカードがすべて知らせに替わり、どれからでも戻せる。ほかのノートは残る', async () => {
    const [note, other] = [noteOf(), noteOf({ title: 'ほかのノート' })];
    // biome-ignore lint/suspicious/noDocumentCookie: 並べ方を、同じノートをまとめない時系列にする
    document.cookie = 'knowledge-feed-view=timeline';
    await render(
      <FeedRows
        items={[item(note, 3), item(other, 2), item(note, 1)]}
        initialView="timeline"
        bookmarked={null}
        readable={{}}
        viewerId={viewerId}
      />,
    );
    expect(buttons(mute)).toHaveLength(2);
    await press(mute, 1);
    const undos = buttons('元に戻す');
    expect(undos).toHaveLength(2);
    // フォーカスは、押したカードの「元に戻す」に移す
    expect(document.activeElement).toBe(undos[1]);
    expect(titleLink()?.textContent).toBe('ほかのノート');

    await press('元に戻す', 0);
    expect(buttons(mute)).toHaveLength(2);
    expect(cards()[0]?.contains(document.activeElement)).toBe(true);
  });
});

it('既読の規程はこの端末で読んだ版より新しいときだけ更新を示す', async () => {
  const note = noteOf();
  const now = Date.parse('2026-12-01T00:00:00Z');
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
  const props = { publishedRevision: 2, viewerId };
  const label = 'この端末で読んだ後に更新';
  const read = (revision: number) =>
    recordRead(localStorage, viewerId, { noteId: note.id, revision, heading: null }, now);
  try {
    read(1);
    await show(note, props);
    expect(cards()[0]?.textContent).toContain(label);
    await show(note, { ...props, viewerId: 'another' });
    expect(cards()[0]?.textContent).not.toContain(label);
    await show(note, props);
    expect(cards()[0]?.textContent).toContain(label);
    read(2);
    await act(async () => window.dispatchEvent(new StorageEvent('storage', { key: READING_KEY })));
    expect(cards()[0]?.textContent).not.toContain(label);
  } finally {
    clock.mockRestore();
    localStorage.removeItem(READING_KEY);
  }
});
