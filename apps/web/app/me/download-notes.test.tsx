// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages } from '../../i18n/testing';
import { DownloadNotes } from './download-notes';

const getDraft = vi.hoisted(() => vi.fn());
const list = vi.hoisted(() => vi.fn());
vi.mock('../../lib/api', () => ({
  API_PREFIX: '/api/v1',
  browserApi: { notes: { getDraft }, me: { notes: { list } } },
}));

let root: Root;
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  list.mockReset();
  getDraft.mockReset();
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () =>
    root.render(
      <WithMessages>
        <DownloadNotes />
      </WithMessages>,
    ),
  );
  await press('自分のノートをダウンロード');
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

const note = (id: string, title: string) => ({
  id,
  title,
  version: 0,
  tags: [] as string[],
  provisionalTitle: 'メモの冒頭',
  publishedRevision: null,
  updatedAt: '2026-11-26T01:00:00Z',
});
const press = (name: string) =>
  act(async () => {
    const button = [...document.querySelectorAll('button')].find((b) => b.textContent === name);
    if (!button) throw new Error(name);
    button.click();
  });
const choose = (name: string) =>
  act(async () => {
    const label = [...document.querySelectorAll('label')].find((l) =>
      l.textContent?.includes(name),
    );
    const control = label?.querySelector<HTMLElement>('[role=radio], [role=checkbox]');
    if (!control) throw new Error(name);
    control.click();
  });
const form = () => {
  const element = document.querySelector<HTMLFormElement>('form[action]');
  if (!element) throw new Error('フォームがない');
  return element;
};
const fields = () => [...new FormData(form())];
const disabled = () => form().querySelector('[type=submit]')?.getAttribute('aria-disabled');

it('全件は一覧を読まず、選んだときは続きのページでも選択を保って ID を渡す', async () => {
  expect(form().getAttribute('action')).toBe('/api/v1/me/notes.zip');
  expect(form().method).toBe('post');
  expect(fields()).toEqual([['mode', 'all']]);
  expect(list).not.toHaveBeenCalled();
  list
    .mockResolvedValueOnce({ notes: [note('a', '議事録')], nextCursor: 'next' })
    .mockResolvedValueOnce({ notes: [note('a', '議事録'), note('b', '')], nextCursor: null });
  await choose('ノートを選ぶ');
  expect(list).toHaveBeenCalledWith(expect.objectContaining({ state: 'all' }));
  expect(disabled()).toBe('true');
  await choose('議事録');
  await press('続きを表示');
  expect(list).toHaveBeenLastCalledWith(expect.objectContaining({ state: 'all', cursor: 'next' }));
  expect(document.querySelectorAll('[role=checkbox]')).toHaveLength(2);
  await choose('メモの冒頭');
  expect(fields()).toEqual([
    ['mode', 'selected'],
    ['id', 'a'],
    ['version', '0'],
    ['id', 'b'],
    ['version', '0'],
  ]);
  expect(disabled()).not.toBe('true');
  await choose('すべてのノート');
  expect(fields()).toEqual([['mode', 'all']]);
  await choose('ノートを選ぶ');
  await choose('議事録');
  expect(fields()).toEqual([
    ['mode', 'selected'],
    ['id', 'b'],
    ['version', '0'],
  ]);
});

it('続きのページで選んだ原稿が更新されていたら、その原稿だけ選び直す', async () => {
  list
    .mockResolvedValueOnce({ notes: [note('a', '議事録'), note('b', '予定')], nextCursor: 'next' })
    .mockResolvedValueOnce({
      notes: [{ ...note('a', '新しい議事録'), version: 1 }],
      nextCursor: null,
    });
  await choose('ノートを選ぶ');
  await choose('議事録');
  await choose('予定');
  await press('続きを表示');
  expect(fields()).toEqual([
    ['mode', 'selected'],
    ['id', 'b'],
    ['version', '0'],
  ]);
  await choose('新しい議事録');
  expect(fields()).toContainEqual(['version', '1']);
});

it('続きの読み込みに失敗しても選択を保ち、同じところからやり直せる', async () => {
  list
    .mockResolvedValueOnce({ notes: [note('a', '手順')], nextCursor: 'next' })
    .mockRejectedValueOnce(new TypeError())
    .mockResolvedValueOnce({ notes: [note('b', '確認')], nextCursor: null });
  await choose('ノートを選ぶ');
  await choose('手順');
  await press('続きを表示');
  expect(document.querySelector('[role=alert]')).not.toBeNull();
  await press('再読み込み');
  expect(list).toHaveBeenLastCalledWith(expect.objectContaining({ cursor: 'next' }));
  expect(document.querySelector('[role=alert]')).toBeNull();
  expect(fields()).toEqual([
    ['mode', 'selected'],
    ['id', 'a'],
    ['version', '0'],
  ]);
});

it('ノートがなければ選択して送れない', async () => {
  list.mockResolvedValueOnce({ notes: [], nextCursor: null });
  await choose('ノートを選ぶ');
  expect(document.body.textContent).toContain('ノートはまだありません');
  expect(disabled()).toBe('true');
});

it('同名で更新日時も同じノートを本文の書き出しと ID で見分けられる', async () => {
  list.mockResolvedValueOnce({
    notes: [
      { ...note('aaaa0001', '作業メモ'), opening: '初日' },
      { ...note('bbbb0002', '作業メモ'), opening: '翌日' },
    ],
    nextCursor: null,
  });
  await choose('ノートを選ぶ');
  expect(document.body.textContent).toContain('aaaa0001');
  expect(document.body.textContent).toContain('bbbb0002');
  await choose('翌日');
  expect(fields()).toEqual([
    ['mode', 'selected'],
    ['id', 'bbbb0002'],
    ['version', '0'],
  ]);
});

it('一覧を待ちながら切り替えても重ねて読まず、閉じて開くと前の選択を引き継がない', async () => {
  let reply = () => {};
  const first = new Promise((resolve) => {
    reply = () => resolve({ notes: [note('a', '手順')], nextCursor: null });
  });
  list
    .mockReturnValueOnce(first)
    .mockResolvedValueOnce({ notes: [note('b', '別のノート')], nextCursor: null });
  await choose('ノートを選ぶ');
  await choose('すべてのノート');
  await choose('ノートを選ぶ');
  expect(list).toHaveBeenCalledTimes(1);
  await act(async () => reply());
  await choose('手順');
  await press('キャンセル');
  await press('自分のノートをダウンロード');
  expect(fields()).toEqual([['mode', 'all']]);
  await choose('ノートを選ぶ');
  expect(document.body.textContent).not.toContain('手順');
  expect(fields()).toEqual([['mode', 'selected']]);
});

it('送信先を別の枠にし、失敗しても選択とダイアログを残して知らせる', async () => {
  list.mockResolvedValueOnce({ notes: [note('a', '議事録')], nextCursor: null });
  await choose('ノートを選ぶ');
  await choose('議事録');
  await failDownload();
  const selectedFailure = '一覧を再読み込みし、選んだノートを確認してください。';
  expect(document.body.textContent).toContain(selectedFailure);
  expect(document.body.textContent).not.toContain('ログイン');
  await choose('すべてのノート');
  expect(document.body.textContent).not.toMatch(/ダウンロードできませんでした|一覧を再読み込み/);
  await choose('ノートを選ぶ');
  expect(document.body.textContent).toContain(selectedFailure);
  expect(fields()).toContainEqual(['id', 'a']);
  list.mockResolvedValueOnce({
    notes: [{ ...note('a', '新しい議事録'), version: 1 }],
    nextCursor: null,
  });
  await press('一覧を再読み込み');
  expect(fields()).toEqual([['mode', 'selected']]);
  expect(document.body.textContent).toContain('更新されました');
  await choose('新しい議事録');
  expect(fields()).toContainEqual(['version', '1']);
  expect(document.body.textContent).not.toContain('更新されました');
});

async function failDownload() {
  const frame = document.querySelector('iframe');
  expect(form().target).toBeTruthy();
  expect(frame?.name).toBe(form().target);
  await act(async () => {
    form().dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
  await act(async () => {
    frame?.dispatchEvent(new Event('load'));
  });
  expect(document.body.textContent).toContain('ダウンロードできませんでした');
}

it('再読み込みで2ページ目まで選択を照合し、更新と削除だけを外す', async () => {
  const first = { notes: [note('a', '固定')], nextCursor: 'second' };
  list.mockResolvedValueOnce(first).mockResolvedValueOnce({
    notes: [note('b', '変更前'), note('c', '削除予定')],
    nextCursor: null,
  });
  await choose('ノートを選ぶ');
  await choose('固定');
  await press('続きを表示');
  await choose('変更前');
  await choose('削除予定');
  await failDownload();
  list.mockResolvedValueOnce(first).mockRejectedValueOnce(new TypeError());
  await press('一覧を再読み込み');
  expect(fields()).toContainEqual(['id', 'c']);
  list
    .mockResolvedValueOnce(first)
    .mockResolvedValueOnce({ notes: [{ ...note('b', '変更後'), version: 2 }], nextCursor: null });
  await press('一覧を再読み込み');
  expect(fields()).toEqual([
    ['mode', 'selected'],
    ['id', 'a'],
    ['version', '0'],
  ]);
  expect(document.body.textContent).toContain('更新されました');
  expect(document.querySelector('[role=alert]')?.textContent).toContain('削除予定');
  await choose('変更後');
  expect(fields()).toContainEqual(['version', '2']);
});

it('読み直す途中で先頭に移った原稿も、選択から外れたことを知らせて選び直せる', async () => {
  const first = { notes: [note('a', '先頭')], nextCursor: 'more' };
  list
    .mockResolvedValueOnce(first)
    .mockResolvedValueOnce({ notes: [note('x', '以前の題')], nextCursor: null });
  await choose('ノートを選ぶ');
  await press('続きを表示');
  await choose('以前の題');
  await failDownload();
  const updated = { ...note('x', '更新後の題'), version: 2 };
  list.mockResolvedValueOnce(first).mockResolvedValueOnce({ notes: [], nextCursor: null });
  await press('一覧を再読み込み');
  expect(document.body.textContent).toContain('1 件を選択から外しました');
  expect(fields()).not.toContainEqual(['id', 'x']);
  list.mockResolvedValueOnce({ notes: [updated, ...first.notes], nextCursor: null });
  await press('一覧を再読み込み');
  expect(document.body.textContent).not.toContain('選択から外しました');
  expect(document.body.textContent).toContain('更新されました');
  await choose('更新後の題');
  expect(fields()).toContainEqual(['version', '2']);
});

it('選択から外した原稿も続きまで探し、削除された原稿の案内は繰り返さない', async () => {
  const first = { notes: [note('a', '先頭')], nextCursor: 'more' };
  const updated = { ...note('x', '改訂後'), version: 2 };
  const loadPages = (notes: ReturnType<typeof note>[]) =>
    list.mockResolvedValueOnce(first).mockResolvedValueOnce({ notes, nextCursor: null });
  loadPages([note('x', '改訂前'), note('y', '削除前'), note('z', '移動前')]);
  await choose('ノートを選ぶ');
  await choose('先頭');
  await press('続きを表示');
  for (const name of ['改訂前', '削除前', '移動前']) await choose(name);
  await failDownload();
  loadPages([updated]);
  await press('一覧を再読み込み');
  expect(document.body.textContent).toContain('2 件を選択から外しました');
  loadPages([updated, { ...note('z', '移動後'), version: 2 }]);
  await press('一覧を再読み込み');
  expect(document.body.textContent).not.toContain('選択から外しました');
  const marked = [...document.querySelectorAll('label')].filter((label) =>
    label.textContent.includes('更新されました'),
  );
  expect(marked).toHaveLength(2);
  expect(marked[0]?.textContent).toContain('改訂後');
  expect(marked[1]?.textContent).toContain('移動後');
  expect(fields().filter(([name]) => name === 'id')).toEqual([['id', 'a']]);
});

it('タグと本文で見分け、無題の原稿がなくなれば ID だけを残す', async () => {
  const item = { ...note('lost-12345678', ''), tags: ['東部', '見積'], opening: '冒頭の次の行' };
  list.mockResolvedValueOnce({ notes: [item], nextCursor: null });
  await choose('ノートを選ぶ');
  expect(document.body.textContent).toContain('東部');
  expect(getDraft).not.toHaveBeenCalled();
  getDraft.mockResolvedValueOnce({ ...item, markdown: '確認用の第3段落' });
  await press('本文を確認');
  expect(document.body.textContent).toContain('確認用の第3段落');
  expect(fields()).toEqual([['mode', 'selected']]);
  await choose('見積');
  await failDownload();
  list.mockResolvedValueOnce({ notes: [], nextCursor: null });
  await press('一覧を再読み込み');
  const text = document.body.textContent;
  expect(text).toContain('無題');
  expect(text).toContain('ID 末尾 12345678');
  expect(text).not.toMatch(/確認用|次の行|メモの冒頭|東部|ログイン/);
  expect(getDraft).toHaveBeenCalledTimes(1);
});

it('一覧の版と違う本文は見せず、読み直すまで選択の版を置き換えない', async () => {
  const item = note('a', '納期');
  list.mockResolvedValueOnce({ notes: [item], nextCursor: null });
  await choose('ノートを選ぶ');
  await choose('納期');
  getDraft.mockResolvedValueOnce({ ...item, version: 1, markdown: '選択後の追記' });
  await press('本文を確認');
  expect(document.body.textContent).not.toContain('選択後の追記');
  expect(fields()).toContainEqual(['version', '0']);
  list.mockRejectedValueOnce(new TypeError());
  await press('一覧を再読み込み');
  expect(fields()).toContainEqual(['version', '0']);
  list.mockResolvedValueOnce({ notes: [{ ...item, version: 1 }], nextCursor: null });
  await press('一覧を再読み込み');
  expect(document.body.textContent).toContain('更新されました');
  expect(fields()).toEqual([['mode', 'selected']]);
});

it('同じ原稿を開き直した後に、閉じた確認の本文が届いても表示しない', async () => {
  const item = note('a', '納期');
  list.mockResolvedValueOnce({ notes: [item], nextCursor: null });
  await choose('ノートを選ぶ');
  let finish!: (value: unknown) => void;
  const slow = new Promise((resolve) => {
    finish = resolve;
  });
  getDraft.mockReturnValueOnce(slow).mockRejectedValueOnce(new TypeError());
  await press('本文を確認');
  await press('本文を閉じる');
  await press('本文を確認');
  await act(async () => finish({ ...item, markdown: '閉じた時の本文' }));
  expect(document.body.textContent).toContain('本文を確認できませんでした');
  expect(document.body.textContent).not.toContain('閉じた時の本文');
});

it('全件の失敗が範囲を替えた後に届いても、選択の失敗とは案内しない', async () => {
  list.mockResolvedValueOnce({ notes: [note('a', '議事録')], nextCursor: null });
  await act(async () => {
    form().dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
  await choose('ノートを選ぶ');
  await act(async () => {
    document.querySelector('iframe')?.dispatchEvent(new Event('load'));
  });
  expect(document.body.textContent).not.toMatch(/ダウンロードできませんでした|一覧を再読み込み/);
  await choose('すべてのノート');
  expect(document.body.textContent).toContain('ログイン状態を確認してください。');
});

it('本文を閉じた後に届いた応答で確認を開き直さない', async () => {
  const item = note('a', '東部');
  list.mockResolvedValueOnce({ notes: [item], nextCursor: null });
  await choose('ノートを選ぶ');
  let finish!: () => void;
  getDraft.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = () => resolve({ ...item, markdown: '閉じた本文' });
    }),
  );
  await press('本文を確認');
  await press('本文を閉じる');
  await act(async () => finish());
  expect(document.body.textContent).not.toContain('閉じた本文');
  expect(document.body.textContent).toContain('本文を確認');
});

async function filter(q: string, tag = '') {
  const search = document.querySelector<HTMLFormElement>('form[aria-label="絞り込む"]');
  if (!search) throw new Error('ノートの絞り込みがない');
  await act(async () => {
    for (const [name, value] of Object.entries({ q, tag })) {
      const input = search.elements.namedItem(name);
      if (!(input instanceof HTMLInputElement)) throw new Error(name);
      input.value = value;
    }
    search.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
}
it('検索を切り替えても選択中の原稿と確認した版を保ち、検索結果にない原稿も外せる', async () => {
  list
    .mockResolvedValueOnce({ notes: [note('a', '手元の原稿')], nextCursor: 'first' })
    .mockResolvedValueOnce({ notes: [note('b', '離島見積')], nextCursor: 'more' })
    .mockResolvedValueOnce({ notes: [], nextCursor: null });
  await choose('ノートを選ぶ');
  await choose('手元の原稿');
  await filter(' 離島 ', ' 見積 ');
  expect(list).toHaveBeenLastCalledWith(
    expect.objectContaining({ q: '離島', tag: '見積', state: 'all', cursor: undefined }),
  );
  await choose('離島見積');
  await press('続きを表示');
  expect(list).toHaveBeenLastCalledWith(
    expect.objectContaining({ q: '離島', tag: '見積', cursor: 'more' }),
  );
  expect(fields()).toEqual([
    ['mode', 'selected'],
    ['id', 'a'],
    ['version', '0'],
    ['id', 'b'],
    ['version', '0'],
  ]);
  await choose('手元の原稿');
  expect(fields()).not.toContainEqual(['id', 'a']);
});
it('絞り込みで失敗しても選択は残る。再試行後に更新された原稿だけを選び直す', async () => {
  list
    .mockResolvedValueOnce({ notes: [note('x', '元の原稿')], nextCursor: null })
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce({ notes: [{ ...note('x', '新しい題'), version: 2 }], nextCursor: null });
  await choose('ノートを選ぶ');
  await choose('元の原稿');
  await filter('新しい');
  expect(fields()).toContainEqual(['version', '0']);
  await press('再読み込み');
  expect(list).toHaveBeenLastCalledWith(
    expect.objectContaining({ q: '新しい', cursor: undefined }),
  );
  expect(fields()).toEqual([['mode', 'selected']]);
  await choose('新しい題');
  expect(fields()).toContainEqual(['version', '2']);
});
it('9語では送信せず、8語に直すと検索できる。条件をクリアすると検索欄が空になる', async () => {
  list.mockResolvedValue({ notes: [note('a', '見積')], nextCursor: null });
  await choose('ノートを選ぶ');
  await filter('a b c d e f g h i');
  expect(document.body.textContent).toContain('検索する語を 8 語以内に減らしてください。');
  expect(list).toHaveBeenCalledTimes(1);
  await filter('a b c d e f g h');
  expect(list).toHaveBeenCalledTimes(2);
  expect(document.body.textContent).not.toContain('語以内');
  await press('条件をクリア');
  expect(document.querySelector<HTMLInputElement>('input[name=q]')?.value).toBe('');
});
it('本文を確認できなかったら条件を外して読み直し、条件外の選択と元の版を保つ', async () => {
  const all = { notes: [note('a', '原稿')], nextCursor: null };
  list
    .mockResolvedValueOnce(all)
    .mockResolvedValueOnce({ notes: [note('b', '離島の案件')], nextCursor: null })
    .mockResolvedValueOnce(all);
  getDraft.mockRejectedValueOnce(new Error('通信断'));
  await choose('ノートを選ぶ');
  await choose('原稿');
  await filter('離島', '見積');
  await press('本文を確認');
  await press('一覧を再読み込み');
  expect(list).toHaveBeenLastCalledWith({ match: 'partial', state: 'all', cursor: undefined });
  expect(document.querySelector<HTMLInputElement>('input[name=q]')?.value).toBe('');
  expect(document.querySelector<HTMLInputElement>('input[name=tag]')?.value).toBe('');
  expect(fields()).toEqual([
    ['mode', 'selected'],
    ['id', 'a'],
    ['version', '0'],
  ]);
});

it('濁点を別に入力した同じ語は1語として数え、9語の案内は続きを読んでも残す', async () => {
  const q = 'a b c d e f g が か\u3099';
  list
    .mockResolvedValueOnce({ notes: [note('a', '見積')], nextCursor: null })
    .mockResolvedValueOnce({ notes: [note('a', '見積')], nextCursor: 'next' })
    .mockResolvedValueOnce({ notes: [], nextCursor: null });
  await choose('ノートを選ぶ');
  await filter(q);
  expect(list).toHaveBeenCalledTimes(2);
  await filter('a b c d e f g h i');
  await press('続きを表示');
  expect(list).toHaveBeenLastCalledWith(expect.objectContaining({ q, cursor: 'next' }));
  expect(document.body.textContent).toContain('検索する語を 8 語以内に減らしてください。');
});
