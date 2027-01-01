// @vitest-environment jsdom

import { ORPCError } from '@orpc/client';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages } from '../../i18n/testing';

/** 戻す要求と完全に消す要求。テストが置き換えて、返す順と失敗を決める */
const api = vi.hoisted(() => ({
  restore: async (_id: string, _body: { dailyDate?: string }): Promise<unknown> => ({}),
  purge: async (_id: string, _generation: string): Promise<unknown> => ({}),
}));
const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));
vi.mock('../../lib/api', () => ({
  browserApi: {
    notes: {
      restore: ({ params, body }: { params: { id: string }; body: { dailyDate?: string } }) =>
        api.restore(params.id, body),
      purge: ({
        params: { id },
        headers,
      }: {
        params: { id: string };
        headers: { 'if-match': string };
      }) => api.purge(id, headers['if-match']),
    },
  },
}));

import { rememberTrashed, showsTrashedNote } from '../../lib/trashed-notes';
import { TrashList } from './trash-list';

let root: Root;
beforeEach(() => {
  refresh.mockReset();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  root = createRoot(document.body);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
  api.restore = async () => ({});
  api.purge = async () => ({});
});

const dates = {
  number: 1,
  opening: null,
  visibility: 'public' as const,
  readers: [],
  coEditors: [],
  publishedRevision: null,
  deletedAt: '2026-11-26T01:00:00Z',
  trashGeneration: 1,
  purgeAfter: '2026-12-26T01:00:00Z',
};
const note = (id: string) => ({ id, title: id, provisionalTitle: null, ...dates });
const show = (ids: string[]) =>
  act(async () =>
    root.render(
      <WithMessages>
        <TrashList notes={ids.map(note)} />
      </WithMessages>,
    ),
  );
/** 読み上げの名前（見えている文字か aria-label）が name のボタン */
const button = (name: string) =>
  [...document.querySelectorAll('button')].find(
    (el) => (el.getAttribute('aria-label') ?? el.textContent) === name,
  );
const press = (name: string) =>
  act(async () => {
    const found = button(name);
    if (found === undefined) throw new Error(`ボタン「${name}」がない`);
    found.focus();
    found.click();
  });
const restore = (title: string) => press(`「${title}」を元に戻す`);
/** 「完全に削除」を押し、ダイアログで確かめて消す */
const purge = async (title: string) => {
  await press(`「${title}」を完全に削除`);
  await press('完全に削除');
};
const focusedName = () => document.activeElement?.getAttribute('aria-label');
const titles = () =>
  [...document.querySelectorAll('li')].map((li) => li.querySelector('span')?.textContent);

it('同じ題と移動日時でも、書き出しを照合して佐賀だけを戻せる', async () => {
  await act(async () =>
    root.render(
      <WithMessages>
        <TrashList
          notes={['福岡', '佐賀'].map((opening, i) => ({
            ...note(String(i)),
            title: '西日本週報',
            opening,
          }))}
        />
      </WithMessages>,
    ),
  );
  const row = [...document.querySelectorAll('li')].find((li) => li.textContent.includes('佐賀'));
  expect(document.body.textContent).not.toContain('#1');
  await act(async () => row?.querySelector<HTMLButtonElement>('[data-operation=restore]')?.click());
  expect(document.querySelector('li')?.textContent).toContain('福岡');
  expect(document.querySelectorAll('li')).toHaveLength(1);
});

it('題も書き出しも同じノートにだけ、見分けるための番号を出す', async () => {
  const same = { title: '日報', opening: '本日の予定' };
  await act(async () =>
    root.render(
      <WithMessages>
        <TrashList
          notes={[
            { ...note('0'), ...same, number: 56 },
            { ...note('1'), ...same, number: 57 },
            note('2'),
          ]}
        />
      </WithMessages>,
    ),
  );
  expect(
    [...document.querySelectorAll('li')].map((li) => /#\d\d/.exec(li.textContent)?.[0]),
  ).toEqual(['#56', '#57', undefined]);
  await act(async () => document.querySelector<HTMLElement>('[data-operation=purge]')?.click());
  expect(document.querySelector('[role=alertdialog]')?.textContent).toContain('#56');
});

it('指定した読者を確認してキャンセルでき、確かめて戻したときだけ共有が再開する', async () => {
  const reader = { id: 'r', handle: 'rei', displayName: '玲', disabled: false };
  const shared = {
    ...note('手順'),
    visibility: 'restricted' as const,
    readers: [reader],
    publishedRevision: 2,
  };
  const send = vi.fn().mockResolvedValue({});
  api.restore = send;
  await act(async () =>
    root.render(
      <WithMessages>
        <TrashList notes={[shared]} />
      </WithMessages>,
    ),
  );
  await restore('手順');
  const dialog = document.querySelector('[role=alertdialog]')?.textContent;
  expect(dialog).toContain('@rei');
  expect(dialog).toContain('ブックマーク');
  await press('キャンセル');
  expect(send).not.toHaveBeenCalled();
  expect(titles()).toEqual(['手順']);
  await restore('手順');
  await press('戻す');
  expect(send).toHaveBeenCalledExactlyOnceWith('手順', { trashGeneration: 1 });
  expect(titles()).toEqual([]);
});

it('題のないノートは仮見出しで見分けられ、仮見出しがなければ「無題」だけを出す。戻したあとの案内も同じ名前にする', async () => {
  await act(async () =>
    root.render(
      <WithMessages>
        <TrashList
          notes={[
            { id: 'n-1', title: '経費の手順', provisionalTitle: null, ...dates },
            { id: 'n-2', title: '', provisionalTitle: '打ち合わせのメモ', ...dates },
            { id: 'n-3', title: '', provisionalTitle: null, ...dates },
          ]}
        />
      </WithMessages>,
    ),
  );
  const untitled = () =>
    [...document.querySelectorAll('li')].map((li) => li.textContent?.split('無題').length);
  expect(untitled()).toEqual([1, 2, 2]);
  const button = document.querySelector<HTMLButtonElement>('[aria-label*="打ち合わせのメモ"]');
  await act(async () => button?.click());
  expect(document.querySelector('[role=status]')?.textContent).toContain('打ち合わせのメモ');
  expect(untitled()).toEqual([1, 2]);
});

it('戻したあと、フォーカスを次のノートの「戻す」に移す。最後の行なら前の行に、なくなれば戻したノートのリンクに移す', async () => {
  await show(['甲', '乙', '丙']);
  await restore('乙');
  expect(focusedName()).toBe('「丙」を元に戻す');
  await restore('丙');
  expect(focusedName()).toBe('「甲」を元に戻す');
  await restore('甲');
  expect(document.activeElement?.getAttribute('href')).toContain(encodeURIComponent('甲'));
});

it('返る前にほかのノートも戻したら、最後に押した行の次の、押せる「戻す」にフォーカスを移す', async () => {
  const answers = new Map<string, () => void>();
  api.restore = (id) => new Promise((resolve) => answers.set(id, () => resolve({})));
  await show(['甲', '乙', '丙', '丁', '戊']);
  const answer = (id: string) => act(async () => answers.get(id)?.());
  await restore('甲');
  await restore('丁');
  await restore('丙');
  // 先に押した行が返っても、フォーカスをほかの「戻す」へ移さない（あとで押した「丙」は、まだ送っている間で押せない）
  await answer('甲');
  expect(focusedName()).toBe('「丙」を元に戻す');
  // 次の行（丁）は送っている間で押せないので、その次へ移す
  await answer('丙');
  expect(focusedName()).toBe('「戊」を元に戻す');
  await answer('丁');
  expect(focusedName()).toBe('「戊」を元に戻す');
});

it('「完全に削除」は、題と元に戻せないことを示して確かめてから消し、一覧から外して知らせる。キャンセルすれば消さない', async () => {
  const purged: string[] = [];
  api.purge = async (id) => purged.push(id);
  await show(['甲', '乙']);
  await press('「甲」を完全に削除');
  const dialog = document.querySelector('[role=alertdialog]');
  expect(dialog?.textContent).toContain('甲');
  expect(dialog?.textContent).toContain('元に戻せません');
  await press('キャンセル');
  expect(purged).toEqual([]);
  expect(titles()).toEqual(['甲', '乙']);

  await purge('甲');
  expect(purged).toEqual(['甲']);
  expect(titles()).toEqual(['乙']);
  expect(document.querySelector('[role=status]')?.textContent).toBe('「甲」を完全に削除しました');
});

it('完全に削除したあと、フォーカスを次のノートの「完全に削除」に移す。最後の行なら前の行に、なくなれば消したことの知らせに移す', async () => {
  await show(['甲', '乙', '丙']);
  await purge('乙');
  expect(focusedName()).toBe('「丙」を完全に削除');
  await purge('丙');
  expect(focusedName()).toBe('「甲」を完全に削除');
  await purge('甲');
  expect(document.activeElement?.textContent).toBe('「甲」を完全に削除しました');
});

it('戻している間の行は「完全に削除」も押せない。先に戻した行が返っても、確かめているダイアログを閉じず、フォーカスも動かさない', async () => {
  let answer = () => {};
  api.restore = () =>
    new Promise((resolve) => {
      answer = () => resolve({});
    });
  await show(['甲', '乙']);
  await restore('甲');
  expect(button('「甲」を完全に削除')?.getAttribute('aria-disabled')).toBe('true');
  await press('「乙」を完全に削除');
  const focused = document.activeElement;
  await act(async () => answer());
  expect(titles()).toEqual(['乙']);
  expect(document.querySelector('[role=alertdialog]')).not.toBeNull();
  expect(document.activeElement).toBe(focused);
});

it.each([
  [
    '通信が切れた',
    new Error('offline'),
    'ノートを完全に削除できませんでした。もう一度試してください。',
  ],
  ['もうゴミ箱にない', new ORPCError('NOT_FOUND', { defined: true }), 'ゴミ箱にありません'],
])('%sために完全に削除できなければ、行を残してわけを出す', async (_name, error, text) => {
  api.purge = async () => {
    throw error;
  };
  await show(['甲']);
  await purge('甲');
  expect(titles()).toEqual(['甲']);
  expect(document.querySelector('li [role=alert]')?.textContent).toContain(text);
  expect(document.querySelector('[role=status]')?.textContent).toBe('');
});

it('「完全に削除」は、ブラウザーの AI エージェントには出さない。「戻す」は出す', async () => {
  await show(['甲']);
  await press('「甲」を完全に削除');
  const hidden = (el: Element | null | undefined) => el?.closest('[data-agent-hidden]') != null;
  expect(hidden(button('「甲」を完全に削除'))).toBe(true);
  expect(hidden(document.querySelector('[role=alertdialog]'))).toBe(true);
  expect(hidden(button('「甲」を元に戻す'))).toBe(false);
});

it('戻すか完全に削除したノートは、もうゴミ箱にあるものとして扱わない。できなければ、まだゴミ箱にあるものとして扱う', async () => {
  for (const id of ['n-1', 'n-2', 'n-3']) rememberTrashed(id);
  await show(['n-1', 'n-2', 'n-3']);
  await restore('n-1');
  await purge('n-2');
  api.restore = async () => {
    throw new Error('offline');
  };
  await restore('n-3');
  expect(['n-1', 'n-2', 'n-3'].map((id) => showsTrashedNote(`/notes/${id}`))).toEqual([
    false,
    false,
    true,
  ]);
});

it('戻すか完全に削除しようとして、もうゴミ箱になかったと分かったノートも、ゴミ箱にあるものとして扱わない', async () => {
  const missing = async () => {
    throw new ORPCError('NOT_FOUND', { defined: true, status: 404 });
  };
  api.restore = missing;
  api.purge = missing;
  for (const id of ['n-4', 'n-5']) rememberTrashed(id);
  await show(['n-4', 'n-5']);
  await restore('n-4');
  await purge('n-5');
  expect(['n-4', 'n-5'].map((id) => showsTrashedNote(`/notes/${id}`))).toEqual([false, false]);
});

it('戻すか消したら画面を読み直し、一覧から外れたあとも、済んだことの知らせとフォーカスを残す', async () => {
  await show(['a', 'b', 'c']);
  await restore('a');
  expect(refresh).toHaveBeenCalledTimes(1);
  await show(['b', 'c']);
  expect(document.querySelector('[role=status]')?.textContent).toContain('a');
  expect(focusedName()).toBe('「b」を元に戻す');
  await purge('b');
  expect(refresh).toHaveBeenCalledTimes(2);
  await show(['c']);
  expect(titles()).toEqual(['c']);
  expect(document.querySelectorAll('[role=status] p')).toHaveLength(2);
});

for (const publishedRevision of [null, 1]) {
  it(`${publishedRevision === null ? '下書き' : '公開済み'}の日付を指定して復元し、競合後に指定を外して再試行する`, async () => {
    const dailyDate = '2026-12-22';
    const sent = vi
      .fn()
      .mockRejectedValueOnce(new ORPCError('DAILY_CONFLICT', { defined: true, status: 409 }))
      .mockResolvedValue({});
    api.restore = sent;
    await act(async () =>
      root.render(
        <WithMessages>
          <TrashList notes={[note('普通'), { ...note('訪問'), dailyDate, publishedRevision }]} />
        </WithMessages>,
      ),
    );
    const choices = document.querySelectorAll<HTMLElement>('[role=checkbox]');
    expect(choices).toHaveLength(1);
    const choice = choices[0];
    expect(choice?.getAttribute('aria-checked')).toBe('false');
    const submit = async (count: number) => {
      await act(async () => choice?.click());
      await restore('訪問');
      if (publishedRevision !== null) {
        expect(sent).toHaveBeenCalledTimes(count);
        await press('戻す');
      }
    };
    await submit(0);
    expect(sent).toHaveBeenCalledExactlyOnceWith('訪問', { trashGeneration: 1, dailyDate });
    expect(document.body.textContent).toContain('日付を指定せずに');
    expect(choice?.getAttribute('aria-checked')).toBe('true');
    await submit(1);
    expect(sent.mock.calls).toEqual([
      ['訪問', { trashGeneration: 1, dailyDate }],
      ['訪問', { trashGeneration: 1 }],
    ]);
    expect(titles()).toEqual(['普通']);
  });
}

it('一覧の再取得で同じノートが移し直されたら、前の確認も復元済みの扱いも引き継がない', async () => {
  const render = async (trashGeneration: number) =>
    act(async () =>
      root.render(
        <WithMessages>
          <TrashList notes={[{ ...note('原稿'), trashGeneration }]} />
        </WithMessages>,
      ),
    );
  await render(1);
  await press('「原稿」を完全に削除');
  expect(button('完全に削除')).toBeDefined();
  await render(2);
  expect(button('完全に削除')).toBeUndefined();
  await restore('原稿');
  expect(titles()).toEqual([]);
  await render(3);
  expect(titles()).toEqual(['原稿']);
});

it.each(['復元', '完全削除'])(
  '%sが移し直しと重なったら、一覧を読み直すよう促す',
  async (operation) => {
    const conflict = new ORPCError('CONFLICT', { defined: true, status: 409 });
    const send = vi.fn().mockRejectedValue(conflict);
    api.purge = send;
    api.restore = send;
    await act(async () =>
      root.render(
        <WithMessages>
          <TrashList notes={[{ ...note('原稿'), trashGeneration: 7 }]} />
        </WithMessages>,
      ),
    );
    if (operation === '復元') await restore('原稿');
    else await purge('原稿');
    expect(send).toHaveBeenCalledExactlyOnceWith(
      '原稿',
      operation === '復元' ? { trashGeneration: 7 } : '7',
    );
    expect(document.body.textContent).toContain('再読み込み');
    expect(titles()).toEqual(['原稿']);
  },
);
