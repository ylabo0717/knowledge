// @vitest-environment jsdom
import { EditorView } from '@codemirror/view';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages } from '../../../i18n/testing';

const router = vi.hoisted(() => ({ bfcacheId: 'first', refresh: () => {} }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));
const notes = vi.hoisted(() => ({
  like: vi.fn(),
  unlike: vi.fn(),
  mute: vi.fn(),
}));
const comments = vi.hoisted(() => ({
  like: vi.fn(),
  list: vi.fn(async () => ({ comments: [] })),
}));
vi.mock('../../../lib/api', () => ({
  browserApi: { notes, comments, notifications: { count: async () => ({ count: 0 }) } },
}));

import type { CommentThread, LikeState } from '../../../lib/api';
import { FreshOnOpen } from '../../fresh-on-open';
import { Comments } from './comments';
import { LikeButton, LikeScope } from './like-button';
import { MuteNoteButton } from './mute-note-button';

/** ページを描いたときに、サーバーから届くもの */
interface Arrived {
  likes: LikeState;
  muted: boolean;
  comments: CommentThread[] | null;
}
const before: Arrived = {
  likes: { count: 0, liked: false },
  muted: false,
  comments: [],
};
const comment: CommentThread = {
  id: 'c-1',
  deleted: false,
  parentId: null,
  author: { id: 'u-2', handle: 'suzuki', displayName: '鈴木', disabled: false },
  authorType: 'human',
  body: '届いたコメント',
  html: '<p>届いたコメント</p>',
  quote: null,
  createdAt: '2026-12-23T10:00:00+09:00',
  editedAt: null,
  version: 0,
  likes: { count: 0, liked: false },
  permissions: { edit: false },
  replies: [],
};

let root: Root;
const show = (arrived: Partial<Arrived>) => {
  const { likes, muted, comments } = { ...before, ...arrived };
  return act(async () =>
    root.render(
      <WithMessages>
        <LikeScope id="n-1" initial={likes} canLike hint={null}>
          <FreshOnOpen>
            <MuteNoteButton id="n-1" initial={muted} />
          </FreshOnOpen>
          <LikeButton place="bottom" />
          <Comments
            noteId="n-1"
            initial={comments}
            acceptsComments
            writer={{ userId: 'u-1', editorMode: 'source', fileMaxMib: 100 }}
          />
        </LikeScope>
      </WithMessages>,
    ),
  );
};
/** 別の画面へ移ったあと、リンクでこのノートを開き直す。隠れて残っていた画面に、いまの値が届く */
const reopen = (arrived: Partial<Arrived>) => {
  router.bfcacheId = `${router.bfcacheId}+`;
  return show(arrived);
};
const button = (name: string) =>
  [...document.querySelectorAll('button')].find((b) => b.textContent?.includes(name));
const pressed = (name: string) => button(name)?.getAttribute('aria-pressed');
const text = () => document.body.textContent;

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  // 見たコメントを既読にする見張り。ここでは何も見えない
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal('matchMedia', () => ({
    matches: true,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;
  for (const call of Object.values(notes)) call.mockReset();
  router.bfcacheId = 'first';
  const container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await show({});
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

const changed: Arrived = {
  likes: { count: 3, liked: true },
  muted: true,
  comments: [comment],
};

it.each([
  ['開き直した', reopen],
  ['読み直した', show],
])('%sら、ほかの画面で変わったあとの値を出す', async (_, arrive) => {
  await arrive(changed);
  expect(button('いいね')?.textContent).toContain('3');
  expect(pressed('いいね')).toBe('true');
  expect(pressed('ミュート')).toBe('true');
  expect(text()).toContain('届いたコメント');
});

it('この画面で付けたいいねを、ほかの画面で取り消していたら、開き直したときに取り消した状態を出す', async () => {
  notes.like.mockResolvedValue({ count: 1, liked: true });
  await act(async () => button('いいね')?.click());
  expect(pressed('いいね')).toBe('true');
  // 開いたときと同じ値が届く
  await reopen({});
  expect(pressed('いいね')).toBe('false');
});

it('コメントに付けたいいねも、ほかの画面で取り消していたら、開き直したときに取り消した状態を出す', async () => {
  const like = () => document.querySelector<HTMLElement>('article button[aria-pressed]');
  await reopen({ comments: [comment] });
  comments.like.mockResolvedValue({ count: 1, liked: true });
  await act(async () => like()?.click());
  expect(like()?.getAttribute('aria-pressed')).toBe('true');
  await reopen({ comments: [comment] });
  expect(like()?.getAttribute('aria-pressed')).toBe('false');
  expect(like()?.textContent).toBe('いいね 0');
});

it('前に開いていたときの「ミュートしました」や、できなかった知らせは、開き直したら消す', async () => {
  notes.mute.mockResolvedValue({ muted: true });
  notes.like.mockRejectedValue(new TypeError('Failed to fetch'));
  await act(async () => button('ミュート')?.click());
  await act(async () => button('いいね')?.click());
  expect(document.querySelectorAll('[role=alert]')).toHaveLength(1);
  const told = () =>
    [...document.querySelectorAll('[role=status]')].map((status) => status.textContent).join('');
  expect(told()).not.toBe('');
  await reopen({ muted: true });
  expect(document.querySelectorAll('[role=alert]')).toHaveLength(0);
  expect(told()).toBe('');
});

it('開き直したときにコメントだけが取れなければ、前の一覧を残し、何も保存していない人に「保存しました」と言わない', async () => {
  await reopen({ comments: [comment] });
  await reopen({ comments: null });
  expect(text()).toContain('届いたコメント');
  expect(document.querySelector('[role=alert]')?.textContent).toContain(
    '最新のコメントを読み込めませんでした。',
  );
  expect(text()).not.toContain('保存しました');
});

it('コメントの書きかけは、開き直しても残す', async () => {
  const editor = () => {
    const element = document.querySelector<HTMLElement>('.comment-form .cm-editor');
    return element && EditorView.findFromDOM(element);
  };
  await act(async () => editor()?.dispatch({ changes: { from: 0, insert: '書きかけ' } }));
  await reopen({ comments: [comment] });
  expect(text()).toContain('届いたコメント');
  expect(editor()?.state.doc.toString()).toBe('書きかけ');
});
