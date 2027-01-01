// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages } from '../../../../../i18n/testing';
import type { TokenWrite, TokenWritePreview } from '../../../../../lib/api';
import { wasTrashed } from '../../../../../lib/trashed-notes';

const revert = vi.hoisted(() => vi.fn());
vi.mock('../../../../../lib/api', () => ({ browserApi: { me: { tokens: { revert } } } }));
const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));

import { RevertWrites } from './revert-writes';

const note = (id: string, action: TokenWrite['action'], number = 1) => ({
  id,
  number,
  title: `題 ${id}`,
  action,
  published: false,
  opening: null,
  provisionalTitle: null,
  revision: 1,
  updatedAt: '2026-12-27T00:00:00Z',
});
const written = [note('n-new', 'trash'), note('n-old', 'restore')];

let root: Root;
let container: HTMLElement;
const render = (notes: TokenWritePreview[]) =>
  act(async () =>
    root.render(
      <WithMessages>
        <RevertWrites tokenId="t-1" since={null} notes={notes} none="書き込みはない" />
      </WithMessages>,
    ),
  );
/** 「まとめて戻す」を押し、確かめるダイアログでも押す */
const revertAll = async () => {
  for (const area of ['', '[role=alertdialog] ']) {
    const found = [...document.querySelectorAll<HTMLElement>(`${area}button`)].find(
      (button) => button.textContent === 'まとめて戻す',
    );
    if (found === undefined) throw new Error('「まとめて戻す」がない');
    await act(async () => found.click());
  }
};

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  refresh.mockReset();
  revert.mockReset().mockResolvedValue({ notes: written });
  container = document.createElement('main');
  document.body.append(container);
  root = createRoot(container);
  await render(written);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

it('同じ題でも書き出しを見て対象を絞り、確認した版だけを送る', async () => {
  await render(
    written.map((item, i) => ({
      ...item,
      title: '西日本週報',
      opening: i === 0 ? '福岡' : '佐賀',
      revision: 1,
    })),
  );
  expect(container.textContent).toContain('福岡');
  expect(container.textContent).toContain('佐賀');
  const boxes = container.querySelectorAll<HTMLInputElement>('input[type=checkbox]');
  await act(async () => boxes[0]?.click());
  await act(async () => container.querySelector('button')?.click());
  const dialog = document.querySelector('[role=alertdialog]');
  expect(dialog?.textContent).toContain('佐賀');
  expect(dialog?.textContent).not.toContain('福岡');
  await act(async () => [...(dialog?.querySelectorAll('button') ?? [])].at(-1)?.click());
  expect(revert).toHaveBeenCalledWith({
    tokenId: 't-1',
    since: null,
    selected: [{ id: 'n-old', revision: 1 }],
  });
});

it('対象のノートを題と番号で示し、戻す前に開ける。題・書き出しが同じでも番号で見分けられる', async () => {
  await render([
    { ...note('n-a', 'trash', 56), title: '' },
    { ...note('n-b', 'restore', 57), title: '' },
  ]);
  const rows = [...container.querySelectorAll('li')];
  expect(rows.map((li) => /#\S+/.exec(li.textContent)?.[0])).toEqual(['#56', '#57']);
  expect(rows.map((li) => li.querySelector('a')?.getAttribute('href'))).toEqual([
    '/notes/n-a/revisions',
    '/notes/n-b/revisions',
  ]);
  expect(
    [...container.querySelectorAll('input')].map((box) => box.getAttribute('aria-label')?.trim()),
  ).toEqual(['戻す対象 無題 #56', '戻す対象 無題 #57']);
  await act(async () => container.querySelector('button')?.click());
  const dialog = [...document.querySelectorAll('[role=alertdialog] li')].map(
    (li) => li.textContent,
  );
  expect(dialog).toEqual(['無題 #56 · ゴミ箱へ移動', '無題 #57 · 書く前に戻す']);
  expect(document.body.textContent).not.toContain('n-a');
});

it('まとめて戻したら、「戻る」で前の一覧やノートを古いまま出さないよう読み直し、したことは残す', async () => {
  await revertAll();
  expect(refresh).toHaveBeenCalledOnce();
  expect(wasTrashed('n-new')).toBe(true);
  expect(wasTrashed('n-old')).toBe(false);
  // 読み直すと、戻す書き込みはもうない
  await render([]);
  expect(container.querySelector('[role=status]')?.textContent).not.toBe('');
  expect(container.textContent).toContain('題 n-new');
  expect(container.textContent).not.toContain('書き込みはない');
});

it('戻せなければ読み直さない', async () => {
  revert.mockRejectedValue(new Error('届かない'));
  await revertAll();
  expect(refresh).not.toHaveBeenCalled();
});

it('戻す書き込みがなければ、ないことを出す', async () => {
  await render([]);
  expect(container.textContent).toContain('書き込みはない');
});

it('あとから編集された件数を確認でき、結果にも変更しないノートと再公開の案内が残る', async () => {
  const unchanged = [note('later', 'keep'), { ...note('public', 'republish'), published: true }];
  await render([...written, ...unchanged]);
  await act(async () => container.querySelector('button')?.click());
  const dialog = document.querySelector('[role=alertdialog]');
  expect(dialog?.textContent).toContain('あとから編集された 1 件は変更しません');
  await act(async () => [...(dialog?.querySelectorAll('button') ?? [])].at(-1)?.click());
  await render(unchanged);
  expect(container.textContent).toContain('題 later');
  expect(container.querySelector('a[href="/notes/public/edit"]')?.textContent).toContain(
    '題 public',
  );
  expect(container.querySelector('[role=status]')?.textContent).toContain('1 件は変更していません');
});

it('別のタブで先に戻した場合、読み直して候補がなくなっても理由を残す', async () => {
  revert.mockResolvedValue({ notes: [] });
  await revertAll();
  expect(refresh).toHaveBeenCalledOnce();
  for (const remaining of [[], [note('later', 'keep')]]) {
    await render(remaining);
    expect(container.textContent).toContain('選んだノートはもう対象にありません');
  }
});

it('ゴミ箱に移した無題のノートと変更しないノートを、再読み込み後も照合できる', async () => {
  const trash = {
    ...note('saga', 'trash', 56),
    title: '',
    provisionalTitle: '西日本週報',
    opening: '佐賀',
  };
  const keep = { ...note('held', 'keep'), title: '', provisionalTitle: '東日本週報' };
  await render([trash, keep]);
  revert.mockResolvedValue({
    notes: [{ id: trash.id, number: 56, title: '', action: 'trash', published: false }],
  });
  await revertAll();
  await render([keep]);
  expect(container.textContent).toContain('西日本週報');
  expect(container.textContent).toContain('佐賀');
  expect(container.textContent).toContain('#56');
  expect(container.textContent).toContain('東日本週報');
});

it('選択後に編集された無題の原稿は、変更しなかった結果に最新の仮見出しと書き出しを一度だけ出す', async () => {
  const original = {
    ...note('saga', 'trash', 56),
    title: '',
    provisionalTitle: '西日本週報',
    opening: '佐賀',
  };
  await render([original]);
  revert.mockResolvedValue({
    notes: [{ id: original.id, number: 56, title: '', action: 'keep', published: false }],
  });
  await revertAll();
  await render([
    {
      ...original,
      action: 'keep',
      revision: 2,
      provisionalTitle: '九州週報',
      opening: '佐賀の訂正',
    },
  ]);
  expect(container.querySelectorAll('li')).toHaveLength(1);
  expect(container.textContent).toContain('九州週報');
  expect(container.textContent).toContain('佐賀の訂正');
  expect(container.textContent).not.toContain('西日本週報');
  expect(container.textContent).toContain('変更していません');
});
