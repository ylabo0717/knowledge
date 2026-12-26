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
  changeVisibility: vi.fn(),
  changeStatus: vi.fn(),
  getDraft: vi.fn(async () => ({ hasUnpublishedChanges: false })),
}));
const comments = vi.hoisted(() => ({
  like: vi.fn(),
  list: vi.fn(async () => ({ comments: [] })),
}));
vi.mock('../../../lib/api', () => ({ browserApi: { notes, comments } }));

import type { CommentThread, LikeState } from '../../../lib/api';
import { FreshOnOpen } from '../../fresh-on-open';
import { Comments } from './comments';
import { LikeButton, LikeScope } from './like-button';
import { OutdatedButton } from './outdated-button';
import { PickNoteButton } from './pick-note-button';
import { VisibilityControl } from './visibility-control';

/** ページを描いたときに、サーバーから届くもの */
interface Arrived {
  visibility: 'public' | 'private';
  likes: LikeState;
  outdated: boolean;
  picked: boolean;
  comments: CommentThread[] | null;
}
const before: Arrived = {
  visibility: 'private',
  likes: { count: 0, liked: false },
  outdated: false,
  picked: false,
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
  likes: { count: 0, liked: false },
  permissions: { edit: false },
  replies: [],
};

let root: Root;
const show = (arrived: Partial<Arrived>) => {
  const { visibility, likes, outdated, picked, comments } = { ...before, ...arrived };
  return act(async () =>
    root.render(
      <WithMessages>
        <LikeScope id="n-1" initial={likes} canLike hint={null}>
          <FreshOnOpen>
            <VisibilityControl
              id="n-1"
              initial={{ visibility, people: { readers: [], coEditors: [] } }}
              publishedRevision={1}
            />
            <OutdatedButton id="n-1" initial={outdated} />
            <PickNoteButton id="n-1" handle="sato" initial={picked} />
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
const chosen = () =>
  document.querySelector('[role=radio][aria-checked=true]')?.closest('label')?.textContent;
const text = () => document.body.textContent;

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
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
  visibility: 'public',
  likes: { count: 3, liked: true },
  outdated: true,
  picked: true,
  comments: [comment],
};

it.each([
  ['開き直した', reopen],
  ['読み直した', show],
])('%sら、ほかの画面で変わったあとの値を出す', async (_, arrive) => {
  expect(chosen()).toContain('非公開');
  await arrive(changed);
  expect(chosen()).not.toContain('非公開');
  expect(button('いいね')?.textContent).toContain('3');
  expect(pressed('いいね')).toBe('true');
  expect(pressed('情報が古い')).toBe('true');
  expect(pressed('まず読んでほしい')).toBe('true');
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

it('前に開いていたときの「変更しました」や、できなかった知らせは、開き直したら消す', async () => {
  notes.changeVisibility.mockResolvedValue({ visibility: 'public', readers: [], coEditors: [] });
  notes.like.mockRejectedValue(new TypeError('Failed to fetch'));
  notes.changeStatus.mockRejectedValue(new TypeError('Failed to fetch'));
  await act(async () =>
    [...document.querySelectorAll<HTMLElement>('[role=radio]')]
      .find((radio) => radio.getAttribute('aria-checked') === 'false')
      ?.click(),
  );
  await act(async () => button('いいね')?.click());
  await act(async () => button('情報が古い')?.click());
  expect(document.querySelectorAll('[role=alert]')).toHaveLength(2);
  // 共同編集者の欄は、いつも人数を出しているので除く
  const told = () =>
    [...document.querySelectorAll('[role=status]:not(details *)')]
      .map((status) => status.textContent)
      .join('');
  expect(told()).not.toBe('');
  await reopen({ visibility: 'public' });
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
