// @vitest-environment jsdom

import { ORPCError } from '@orpc/client';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages } from '../../../i18n/testing';

const api = vi.hoisted(() => ({
  changeVisibility: vi.fn(),
  getDraft: vi.fn(),
  addCoEditor: vi.fn(),
  removeCoEditor: vi.fn(),
}));
const users = vi.hoisted(() => ({ list: vi.fn() }));
const comments = vi.hoisted(() => ({ list: vi.fn() }));
vi.mock('../../../lib/api', () => ({ browserApi: { notes: api, users, comments } }));
const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh, bfcacheId: 'opened' }) }));

import { VisibilityControl } from './visibility-control';

type Initial = Parameters<typeof VisibilityControl>[0]['initial'];
let root: Root;
const show = (initial: Initial, publishedRevision: number | null = 1) =>
  act(async () =>
    root.render(
      <WithMessages>
        <VisibilityControl
          key={JSON.stringify(initial)}
          id="n-1"
          initial={initial}
          publishedRevision={publishedRevision}
        />
      </WithMessages>,
    ),
  );
const showDraft = ({
  visibility,
  ...people
}: { visibility: Initial['visibility'] } & NonNullable<Initial['people']>) =>
  show({ visibility, people });
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  for (const mock of [...Object.values(api), users.list, comments.list, refresh]) mock.mockReset();
  comments.list.mockResolvedValue({ comments: [], commentCount: 0, commentVersion: 'empty' });
  api.getDraft.mockResolvedValue({ hasUnpublishedChanges: false });
  const container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () =>
    root.render(
      <WithMessages>
        <VisibilityControl
          id="n-1"
          initial={{ visibility: 'private', people: { readers: [], coEditors: [] } }}
          publishedRevision={1}
        />
      </WithMessages>,
    ),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

const radios = () => [...document.querySelectorAll('[role=radio]')];
const label = (radio: Element | undefined) => radio?.closest('label')?.textContent;
const chosen = () =>
  radios()
    .filter((radio) => radio.getAttribute('aria-checked') === 'true')
    .map(label);
const choose = (name: string) =>
  act(async () =>
    radios()
      .find((radio) => label(radio) === name)
      ?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })),
  );
const choosePublic = () => choose('公開');
const alertText = () => document.querySelector('[role=alert]')?.textContent;
const statusText = () => document.querySelector('[role=status]')?.textContent;
const lost = new TypeError('Failed to fetch');

const button = (name: string) =>
  [...document.querySelectorAll('button')].find((b) => b.textContent === name);
const click = (element: Element | undefined | null) =>
  act(async () =>
    element?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })),
  );
const apply = () => click(button('変更を反映'));
const applyPublic = async () => {
  await choosePublic();
  await apply();
};
const PENDING = 'まだ反映していません。';

it('選んだだけでは送らず、「変更を反映」を押すと、見ていた公開範囲と人も付けて送り、応答の公開範囲を出す', async () => {
  api.changeVisibility.mockResolvedValue({ visibility: 'public', readers: [], coEditors: [] });
  await choosePublic();
  expect(api.changeVisibility).not.toHaveBeenCalled();
  expect(statusText()).toBe(PENDING);
  expect(document.body.textContent).toContain('ログインした人は全員読めるようになります');
  await apply();
  expect(api.changeVisibility).toHaveBeenCalledExactlyOnceWith({
    id: 'n-1',
    visibility: 'public',
    readers: [],
    publishedRevision: 1,
    expectedCommentVersion: 'empty',
    confirmed: { visibility: 'private', readers: [] },
  });
  expect(chosen()).toEqual(['公開']);
  expect(statusText()).toBe('公開にしました。ログインした人は全員読めます。');
  expect(button('変更を反映')).toBeUndefined();
  expect(refresh).toHaveBeenCalledTimes(1);
});

it('左右のキーで選択肢を通り過ぎても、何も送らず、選んでいた読める人も残る', async () => {
  await showDraft(restricted(hanako, taro));
  const arrow = (key: string) =>
    act(async () =>
      document.activeElement?.dispatchEvent(
        new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }),
      ),
    );
  document.querySelector<HTMLElement>('[role=radio][aria-checked=true]')?.focus();
  await arrow('ArrowLeft');
  expect(chosen()).toEqual(['公開']);
  await arrow('ArrowRight');
  expect(chosen()).toEqual(['指定した人だけ']);
  expect(people()).toEqual(['花花子 @hanako', '太太郎 @taro']);
  // 元に戻ったので、反映するものはない
  expect(button('変更を反映')).toBeUndefined();
  expect(statusText()).toBe('');
  expect(api.changeVisibility).not.toHaveBeenCalled();
});

it('キャンセルすると、送らずに、いまの公開範囲と読める人に戻り、フォーカスもそこへ戻る', async () => {
  await showDraft(restricted(hanako));
  await click(document.querySelector('li button'));
  await choose('非公開');
  button('キャンセル')?.focus();
  await click(button('キャンセル'));
  expect(chosen()).toEqual(['指定した人だけ']);
  expect(people()).toEqual(['花花子 @hanako']);
  expect(label(document.activeElement ?? undefined)).toBe('指定した人だけ');
  expect(api.changeVisibility).not.toHaveBeenCalled();
});

it('反映する前に、読めなくなる人と、共同編集者から外れる人の数と名前を出す', async () => {
  await showDraft({ ...restricted(hanako, taro), coEditors: [taro] });
  await choose('非公開');
  expect(document.body.textContent).toContain('読める人から外れる人: 1 人（花子）');
  expect(document.body.textContent).toContain('共同編集者から外れる人: 1 人（太郎）');
  expect(document.body.textContent).toContain('あなたと管理者だけが読めるようになります');
  const described = button('変更を反映')?.getAttribute('aria-describedby') ?? '';
  expect(document.getElementById(described)?.textContent).toContain('花子');
  await choosePublic();
  expect(document.body.textContent).not.toContain('外れる人');
});

it('まだ公開していなければ、公開先を設定しただけで未公開のままだと知らせ、もう読めるとは書かない', async () => {
  const people = { readers: [], coEditors: [] };
  for (const [visibility, name] of [
    ['public', '公開'],
    ['restricted', '指定した人だけ'],
  ] as const) {
    await show({ visibility: 'private', people }, null);
    api.changeVisibility.mockResolvedValue({ visibility, ...people });
    await choose(name);
    expect(document.body.textContent).toContain('未公開のまま');
    expect(document.body.textContent).not.toMatch(/読め(ます|る)ようになります/);
    await click(button('変更を反映'));
    expect(statusText()).toContain('未公開');
    expect(statusText()).not.toMatch(/読め(ます|る)/);
  }
});

it('応答だけが届かず、変わっていたら、いまの公開範囲を出す（公開なのに非公開と見せない）', async () => {
  api.changeVisibility.mockRejectedValue(lost);
  api.getDraft.mockResolvedValue({ visibility: 'public', readers: [], coEditors: [] });
  await applyPublic();
  expect(api.getDraft).toHaveBeenCalledWith({ id: 'n-1' });
  expect(chosen()).toEqual(['公開']);
  expect(statusText()).toBe('公開にしました。ログインした人は全員読めます。');
  expect(alertText()).toBeUndefined();
  expect(refresh).toHaveBeenCalledTimes(1);
});

it('届かず、変わっていなければ、選んだものを残して知らせ、もう一度反映できる', async () => {
  api.changeVisibility.mockRejectedValueOnce(lost);
  api.getDraft.mockResolvedValue({ visibility: 'private', readers: [], coEditors: [] });
  await applyPublic();
  expect(chosen()).toEqual(['公開']);
  expect(statusText()).toBe(PENDING);
  expect(alertText()).toBe('公開範囲を変更できませんでした。もう一度試してください。');
  api.changeVisibility.mockResolvedValue({ visibility: 'public', readers: [], coEditors: [] });
  await apply();
  expect(statusText()).toBe('公開にしました。ログインした人は全員読めます。');
  expect(alertText()).toBeUndefined();
});

it('届かず、読み直しもできなければ、いまの公開範囲が分からないので、元に戻したようには見せない', async () => {
  // 公開範囲の変更も、そのあとの読み直しも届かない
  api.changeVisibility.mockImplementationOnce(async () => {
    api.getDraft.mockRejectedValueOnce(lost);
    throw lost;
  });
  await applyPublic();
  api.changeVisibility.mockRejectedValue(lost);
  expect(alertText()).toBe(
    '公開範囲を変更できたかどうかを確認できませんでした。通信状況を確認して、もう一度「変更を反映」を押してください。',
  );
  expect(button('キャンセル')).toBeUndefined();
  // 前の公開範囲を選び直しても、いまの公開範囲とは限らないので、反映できるままにする
  await choose('非公開');
  expect(button('変更を反映')).toBeDefined();
  api.getDraft.mockResolvedValue({ visibility: 'private', readers: [], coEditors: [] });
  await apply();
  expect(chosen()).toEqual(['非公開']);
  expect(alertText()).toBeUndefined();
  expect(button('変更を反映')).toBeUndefined();
});

it('変えられたか分からないあとに、別の公開範囲を選んで断られたら、自分の変更かもしれないので、ほかの画面のせいにしない', async () => {
  // 公開範囲の変更も、そのあとの読み直しも届かない
  api.changeVisibility.mockImplementationOnce(async () => {
    api.getDraft.mockRejectedValueOnce(lost);
    throw lost;
  });
  await applyPublic();
  await choose('指定した人だけ');
  const current = { visibility: 'public', readers: [], coEditors: [] };
  api.changeVisibility.mockRejectedValueOnce(
    new ORPCError('PUBLISH_TARGET_CHANGED', { defined: true, status: 409, data: { current } }),
  );
  await apply();
  expect(chosen()).toEqual(['公開']);
  expect(alertText()).toContain('変更を反映していません');
  expect(alertText()).not.toContain('ほかの画面');
});

it('変えられたか分からないあとに、もう一度送って断られたら、分からないままわけを出す', async () => {
  // 公開範囲の変更も、そのあとの読み直しも届かない
  api.changeVisibility.mockImplementationOnce(async () => {
    api.getDraft.mockRejectedValueOnce(lost);
    throw lost;
  });
  await applyPublic();
  api.changeVisibility.mockRejectedValueOnce(
    new ORPCError('FORBIDDEN', { defined: true, status: 403 }),
  );
  await apply();
  expect(button('変更を反映')).toBeDefined();
  expect(button('キャンセル')).toBeUndefined();
  expect(alertText()).toBeTruthy();
});

it('ほかの画面で公開範囲か人が変わっていて断られたら、選んだものを捨てて、いまの状態を出す', async () => {
  await showDraft(restricted(hanako));
  const refused = (current: ReturnType<typeof restricted>) =>
    new ORPCError('PUBLISH_TARGET_CHANGED', { defined: true, status: 409, data: { current } });
  api.changeVisibility.mockRejectedValueOnce(refused(restricted(hanako, taro)));
  await choose('非公開');
  await apply();
  expect(chosen()).toEqual(['指定した人だけ']);
  expect(people()).toEqual(['花花子 @hanako', '太太郎 @taro']);
  expect(alertText()).toContain('変更を反映していません');
  expect(refresh).toHaveBeenCalledTimes(1);
  // 前に送ったものが届いていて、送り直しが断られたなら、反映できている
  api.changeVisibility.mockRejectedValueOnce(
    refused({ visibility: 'public', readers: [], coEditors: [] } as never),
  );
  await applyPublic();
  expect(chosen()).toEqual(['公開']);
  expect(alertText()).toBeUndefined();
  expect(statusText()).toContain('公開にしました');
});

it('送っている間に続けて押しても、1 回だけ送り、選び直せない', async () => {
  let answer = (_: unknown) => {};
  api.changeVisibility.mockReturnValue(
    new Promise((resolve) => {
      answer = resolve;
    }),
  );
  await choosePublic();
  const pressed = button('変更を反映');
  await click(pressed);
  await click(pressed);
  await choose('指定した人だけ');
  expect(api.changeVisibility).toHaveBeenCalledOnce();
  expect(chosen()).toEqual(['公開']);
  await act(async () => answer({ visibility: 'public', readers: [], coEditors: [] }));
  expect(statusText()).toContain('公開にしました');
});

const hanako = { id: 'u2', handle: 'hanako', displayName: '花子', disabled: false };
const taro = { id: 'u3', handle: 'taro', displayName: '太郎', disabled: false };
const restricted = (...readers: (typeof hanako)[]) => ({
  visibility: 'restricted' as const,
  readers,
  coEditors: [],
});
/** 選んだ人の一覧と足す欄。読める人の欄か、共同編集者の欄 */
const picker = (title: string) => document.querySelector(`section[aria-label="${title}"]`);
const people = (title = '指定読者') =>
  [...(picker(title)?.querySelectorAll('li') ?? [])].map((li) => li.textContent);
const input = (title = '指定読者') =>
  picker(title)?.querySelector<HTMLInputElement>('input[role=combobox]') ?? null;
const options = () => [...document.querySelectorAll('[role=option]')];
/** 足す欄に打って、候補が出るまで待つ */
async function search(text: string, title?: string) {
  vi.useFakeTimers();
  await act(async () => {
    const field = input(title);
    if (field === null) throw new Error('足す欄がない');
    field.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, text);
    field.dispatchEvent(new InputEvent('input', { bubbles: true, data: text }));
  });
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  vi.useRealTimers();
}

it('「指定した人だけ」を選ぶと、読める人の一覧と足す欄を出す。ほかの公開範囲では出さない', async () => {
  expect(input()).toBeNull();
  await choose('指定した人だけ');
  expect(chosen()).toEqual(['指定した人だけ']);
  expect(input()).not.toBeNull();
  expect(picker('指定読者')?.textContent).toContain('なし');
});

it('検索して選ぶと足し、すでに足した人は候補に出さない。足したあとは続けて検索できる', async () => {
  await showDraft(restricted(taro));
  users.list.mockResolvedValue({ users: [hanako, taro] });
  await search('a');
  expect(options().map((option) => option.textContent)).toEqual(['花花子@hanako']);
  await click(options()[0]);
  expect(people()).toEqual(['太太郎 @taro', '花花子 @hanako']);
  expect(input()?.value).toBe('');
  api.changeVisibility.mockResolvedValue(restricted(hanako, taro));
  await apply();
  expect(api.changeVisibility).toHaveBeenCalledExactlyOnceWith({
    id: 'n-1',
    visibility: 'restricted',
    readers: ['taro', 'hanako'],
    publishedRevision: 1,
    expectedCommentVersion: 'empty',
    confirmed: { visibility: 'restricted', readers: ['taro'], coEditors: [] },
  });
  expect(people()).toEqual(['花花子 @hanako', '太太郎 @taro']);
  expect(statusText()).toBe('指定した人だけが読めるようにしました。');
});

it('× で外し、フォーカスを次の人の × へ、だれもいなくなれば足す欄へ移す', async () => {
  await showDraft(restricted(hanako, taro));
  const remove = (name: string) =>
    document.querySelector<HTMLButtonElement>(`button[aria-label="${name}さんを外す"]`);
  remove('花子')?.focus();
  await click(remove('花子'));
  expect(people()).toEqual(['太太郎 @taro']);
  expect(document.activeElement).toBe(remove('太郎'));
  await click(remove('太郎'));
  expect(document.activeElement).toBe(input());
  expect(document.body.textContent).toContain('読める人から外れる人: 2 人（花子、太郎）');
});

it('描き直す前に続けて外しても、どちらも外れる', async () => {
  await showDraft(restricted(hanako, taro));
  const [first, second] = document.querySelectorAll<HTMLButtonElement>('li button');
  await act(async () => {
    first?.click();
    second?.click();
  });
  expect(people()).toEqual([]);
});

it('一致する人が多くて、選んでいない人が候補に入りきらなければ、全員を選んだとは言わない', async () => {
  const many = Array.from({ length: 20 }, (_, i) => ({ ...hanako, id: `m${i}`, handle: `m${i}` }));
  await showDraft(restricted(...many.slice(0, 12)));
  users.list.mockImplementation(async ({ limit }: { limit: number }) => ({
    users: many.slice(0, limit),
  }));
  await search('花');
  expect(options()).toHaveLength(8);

  await showDraft(restricted(...many));
  await search('花');
  expect(document.body.textContent).toContain('検索する文字を増やしてください');
  expect(document.body.textContent).not.toContain('すでに全員指定しています');
});

const open = (...coEditors: (typeof hanako)[]) => ({
  visibility: 'public' as const,
  readers: [],
  coEditors,
});
const summary = () => document.querySelector('summary')?.textContent;

it('共同編集者を検索して足し、× で外す。畳んだままでも人数が分かる', async () => {
  await showDraft(open());
  expect(summary()).toBe('共同編集者: なし');
  users.list.mockResolvedValue({ users: [hanako] });
  await search('花', '共同編集者');
  api.addCoEditor.mockResolvedValue(open(hanako));
  await click(options()[0]);
  expect(api.addCoEditor).toHaveBeenCalledWith({
    params: { id: 'n-1', handle: 'hanako' },
    body: {},
  });
  expect(people('共同編集者')).toEqual(['花花子 @hanako']);
  expect(summary()).toBe('共同編集者: 1 人');

  api.removeCoEditor.mockResolvedValue(open());
  await click(picker('共同編集者')?.querySelector('li button'));
  expect(api.removeCoEditor).toHaveBeenCalledWith({ id: 'n-1', handle: 'hanako' });
  expect(summary()).toBe('共同編集者: なし');
});

it('非公開のノートで公開範囲を選んだだけなら、反映するまで共同編集者の欄を出さない', async () => {
  await choosePublic();
  expect(button('変更を反映')).toBeDefined();
  expect(picker('共同編集者')).toBeNull();
  api.changeVisibility.mockResolvedValue(open());
  await apply();
  expect(picker('共同編集者')).not.toBeNull();
});

it('非公開では共同編集者の欄を出さない。非公開に変えて公開に戻すと、一覧は空になる', async () => {
  await showDraft(open(hanako));
  api.changeVisibility.mockResolvedValue({ visibility: 'private', readers: [], coEditors: [] });
  await choose('非公開');
  expect(picker('共同編集者')).toBeNull();
  await apply();
  // 共同編集者が外れるときだけ、確かめた一覧も照合させる（外れない変更を、足し引きの食い違いで断らせない）
  expect(api.changeVisibility.mock.lastCall?.[0].confirmed).toMatchObject({
    coEditors: ['hanako'],
  });
  expect(picker('共同編集者')).toBeNull();
  api.changeVisibility.mockResolvedValue(open());
  await applyPublic();
  expect(summary()).toBe('共同編集者: なし');
});

it('公開範囲を選んでいる途中に共同編集者を足しても、選んだものは残る', async () => {
  await showDraft(open());
  await choose('指定した人だけ');
  users.list.mockResolvedValue({ users: [hanako] });
  await search('花', '共同編集者');
  api.addCoEditor.mockResolvedValue(open(hanako));
  await click(options()[0]);
  expect(people('共同編集者')).toEqual(['花花子 @hanako']);
  expect(chosen()).toEqual(['指定した人だけ']);
  expect(button('変更を反映')).toBeDefined();
});

it('足した応答だけが届かなければ、いまの下書きを読み直して、足せたかどうかを見せる', async () => {
  const add = async () => {
    users.list.mockResolvedValue({ users: [hanako] });
    await search('花', '共同編集者');
    await click(options()[0]);
  };
  api.addCoEditor.mockRejectedValue(lost);
  await showDraft(open());
  api.getDraft.mockResolvedValueOnce(open());
  await add();
  expect(alertText()).toBe('共同編集者を変更できませんでした。もう一度試してください。');
  api.getDraft.mockRejectedValueOnce(lost);
  await add();
  expect(alertText()).toContain('共同編集者を変更できたかどうかを確認できませんでした');
  api.getDraft.mockResolvedValueOnce(open(hanako));
  await add();
  expect(alertText()).toBeUndefined();
  expect(people('共同編集者')).toEqual(['花花子 @hanako']);
});

it('足す間に、ほかの画面で非公開に変わっていたら、足さずにいまの公開範囲を出す', async () => {
  await showDraft(open());
  users.list.mockResolvedValue({ users: [hanako] });
  await search('花', '共同編集者');
  api.addCoEditor.mockRejectedValue(
    new ORPCError('NOTE_PRIVATE', {
      defined: true,
      status: 409,
      data: { current: { visibility: 'private', readers: [], coEditors: [] } },
    }),
  );
  await click(options()[0]);
  expect(chosen()).toEqual(['非公開']);
  expect(alertText()).toContain('共同編集者は変更していません');
});

it('選んだ人を読み込めなかったら、だれもいないように見せない', async () => {
  for (const visibility of ['restricted', 'public', 'private'] as const) {
    await show({ visibility, people: null });
    expect(alertText()).toContain('読める人と共同編集者を読み込めませんでした');
    expect(document.body.textContent).not.toContain('まだ誰も');
    expect(summary()).toBeUndefined();
    // 反映すると外れる人を確かめられないので、公開範囲も選ばせない
    await choose(visibility === 'public' ? '非公開' : '公開');
    expect(button('変更を反映')).toBeUndefined();
  }
});

it('共同編集者を続けて外しても、1 人ずつ順に送り、取りこぼさない。返るまで公開範囲も反映しない', async () => {
  await showDraft(open(hanako, taro));
  const answers: ((draft: ReturnType<typeof open>) => void)[] = [];
  api.removeCoEditor.mockImplementation(() => new Promise((resolve) => answers.push(resolve)));
  const answer = (draft: ReturnType<typeof open>) => act(async () => answers.shift()?.(draft));
  const remove = (nth: number) => click(picker('共同編集者')?.querySelectorAll('li button')[nth]);

  await choose('指定した人だけ');
  await remove(0);
  await remove(1);
  // 返る前にもう一度押しても、外すのは 1 回だけ
  await remove(0);
  await apply();
  expect(answers).toHaveLength(1);
  expect(api.changeVisibility).not.toHaveBeenCalled();
  await answer(open(taro));
  await answer(open());
  expect(answers).toHaveLength(0);
  expect(api.removeCoEditor).toHaveBeenCalledTimes(2);
  expect(people('共同編集者')).toEqual([]);
});

it('同姓同名の候補を所属とユーザー名で見分けて選べる', async () => {
  await showDraft(restricted());
  users.list.mockResolvedValue({
    users: [
      { ...hanako, displayName: '田中 彩香', affiliation: '開発部' },
      { ...taro, displayName: '田中 彩香', affiliation: '営業部' },
    ],
  });
  await search('田中彩香');
  expect(options().map((option) => option.textContent)).toEqual([
    '田田中 彩香@hanako開発部',
    '田田中 彩香@taro営業部',
  ]);
  await click(options()[1]);
  expect(people()).toEqual(['田田中 彩香 @taro']);
});

it('共同編集者の候補がなければ別の探し方を案内する', async () => {
  await showDraft(restricted());
  users.list.mockResolvedValue({ users: [] });
  await search('田中', '共同編集者');
  expect(document.body.textContent).toContain('名前の一部かユーザー名');
});

it('兼任者はひとりと数え、指定読者から外したあとも共同編集者として表示する', async () => {
  await showDraft({ ...restricted(hanako), coEditors: [hanako] });
  const audience = () => document.querySelector('[aria-label="公開先の内訳"]')?.textContent;
  expect(audience()).toContain('1 人');
  expect(audience()).toContain('花子 @hanako指定読者・共同編集者');
  await click(picker('指定読者')?.querySelector('button'));
  expect(audience()).toContain('花子 @hanako共同編集者');
  expect(picker('指定読者')?.textContent).toContain('なし');
});

it('無効な共同編集者しかいないとき、空の内訳を出さない', async () => {
  await showDraft({ ...restricted(), coEditors: [{ ...hanako, disabled: true }] });
  expect(document.querySelector('[aria-label="公開先の内訳"]')).toBeNull();
  expect(people('共同編集者')).toHaveLength(1);
});

/** 削除したコメントは、返信が残っていれば印だけが並ぶ */
const threads = [
  { deleted: false, replies: [{}, {}] },
  { deleted: true, replies: [{}] },
];
const linkTo = (text: string) =>
  [...document.querySelectorAll('a')].find((a) => a.textContent === text)?.getAttribute('href');

it('広げる前に、見えるようになる版・確定していない変更・返信も入れたコメントの件数を出し、反映するまで何も送らない', async () => {
  // 1 件だけを読み、件数は一覧の長さではなく全体の数を使う
  comments.list.mockResolvedValue({
    comments: threads.slice(0, 1),
    commentCount: 4,
    commentVersion: 'four',
  });
  api.getDraft.mockResolvedValue({ hasUnpublishedChanges: true });
  await choosePublic();
  const described = button('変更を反映')?.getAttribute('aria-describedby') ?? '';
  const text = document.getElementById(described)?.textContent;
  expect(text).toContain('バージョン 1 の内容です');
  expect(text).toContain('確定していない変更は反映しても見えません。');
  expect(text).toContain('コメント 4 件も見えるようになります。');
  expect(comments.list).toHaveBeenCalledWith({ id: 'n-1', limit: 1 });
  // 件数と中身がずれないよう、ページのコメントの一覧も読み直す
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(linkTo('バージョン 1')).toBe('/notes/n-1/revisions/1?view=full');
  expect(linkTo('編集画面')).toBe('/notes/n-1/edit');
  await click(button('キャンセル'));
  expect(document.body.textContent).not.toContain('コメント');
  expect(api.changeVisibility).not.toHaveBeenCalled();
});

it('照合の値がない応答では、件数を確かめたことにしない', async () => {
  comments.list.mockResolvedValue({ comments: [], commentCount: 0, commentVersion: null });
  await choosePublic();
  expect(alertText()).toContain('コメントの件数と、下書きに変更があるかを確認できませんでした。');
});

it('共有相手がいない限定公開を広げるときは、確定していない変更と書く', async () => {
  api.getDraft.mockResolvedValue({ hasUnpublishedChanges: true });
  await showDraft(restricted());
  await choosePublic();
  expect(document.body.textContent).toContain('確定していない変更は反映しても見えません。');
});

it('「指定した人だけ」から公開に広げるときは、未公開の変更と書く。変更もコメントもなければ、ないと分かる', async () => {
  api.getDraft.mockResolvedValue({ hasUnpublishedChanges: true });
  await showDraft(restricted(hanako));
  await choosePublic();
  expect(document.body.textContent).toContain('未公開の変更は反映しても見えません。');
  await click(button('キャンセル'));
  api.getDraft.mockResolvedValue({ hasUnpublishedChanges: false });
  await choosePublic();
  expect(document.body.textContent).not.toContain('反映しても見えません');
  expect(document.body.textContent).toContain('コメントはありません。');
  expect(refresh).not.toHaveBeenCalled();
});

it('コメントと下書きを確かめ終えるまでは反映できない。確かめられなければ、そう知らせたうえで反映でき、もう一度確かめられる', async () => {
  let fail = (_: Error) => {};
  comments.list.mockReturnValueOnce(
    new Promise((_, reject) => {
      fail = reject;
    }),
  );
  await choosePublic();
  expect(button('変更を反映')?.getAttribute('aria-disabled')).toBe('true');
  await act(async () => fail(lost));
  expect(alertText()).toContain('コメントの件数と、下書きに変更があるかを確認できませんでした。');
  expect(button('変更を反映')?.getAttribute('aria-disabled')).not.toBe('true');
  // 読み直している間も、また失敗しても、押したボタンは残り、フォーカスも動かない
  comments.list.mockReturnValueOnce(
    new Promise((_, reject) => {
      fail = reject;
    }),
  );
  const retry = button('再読み込み');
  retry?.focus();
  await click(retry);
  expect(retry?.getAttribute('aria-disabled')).toBe('true');
  await act(async () => fail(lost));
  expect(retry?.getAttribute('aria-disabled')).not.toBe('true');
  expect(document.activeElement).toBe(retry);
  comments.list.mockResolvedValue({ comments: threads, commentCount: 4, commentVersion: 'four' });
  await click(retry);
  expect(alertText()).toBeUndefined();
  expect(document.body.textContent).toContain('コメント 4 件も見えるようになります。');
  // 件数と中身がずれないよう、ページのコメントの一覧も読み直す
  expect(refresh).toHaveBeenCalledTimes(1);
  // 読めるとボタンは消えるので、確かめるもののすぐ前の文へ移す。ノートの題へは飛ばない
  expect(document.activeElement?.textContent).toBe(
    '反映すると、ログインした人は全員読めるようになります。',
  );
});

it('読める人を足すと、新しく読めるようになる人の名前を出す。もう読める人と、狭める変更では出さない', async () => {
  users.list.mockResolvedValue({ users: [taro] });
  await showDraft(restricted(hanako));
  await search('taro');
  await click(document.querySelector('[role=option]'));
  expect(document.body.textContent).toContain('新しく読めるようになる人: 1 人（太郎）');
  await choose('非公開');
  expect(document.body.textContent).not.toContain('新しく読めるようになる人');
  expect(document.body.textContent).not.toContain('見えるようになるのは');
  await showDraft({ visibility: 'public', readers: [], coEditors: [] });
  await choose('指定した人だけ');
  expect(document.body.textContent).not.toContain('見えるようになるのは');
});

it('まだ公開していなければ、反映しても何も見えないので、版とコメントを出さない', async () => {
  await show({ visibility: 'private', people: { readers: [], coEditors: [] } }, null);
  await choosePublic();
  expect(comments.list).not.toHaveBeenCalled();
  expect(document.body.textContent).not.toContain('見えるようになるのは');
});

it('件数が同じでもやり取りが変わったら止め、確認し直した内容で反映する', async () => {
  await showDraft(restricted(hanako));
  comments.list.mockResolvedValue({ comments: threads, commentCount: 4, commentVersion: 'before' });
  await choosePublic();
  comments.list.mockResolvedValue({ comments: threads, commentCount: 4, commentVersion: 'after' });
  api.changeVisibility.mockResolvedValue({ visibility: 'public', readers: [], coEditors: [] });
  await apply();
  expect(api.changeVisibility).not.toHaveBeenCalled();
  expect(alertText()).toContain('コメントや返信が変わったため');
  expect(refresh).toHaveBeenCalledTimes(2);
  await apply();
  expect(api.changeVisibility).toHaveBeenCalledWith(
    expect.objectContaining({ expectedCommentVersion: 'after' }),
  );
  expect(statusText()).toContain('公開にしました');
});

it('読み直してから保存までにコメントが変わったら最新の件数を見せ、キャンセルできる', async () => {
  await showDraft(restricted(hanako));
  comments.list.mockResolvedValue({ comments: [], commentCount: 0, commentVersion: 'before' });
  await choosePublic();
  api.changeVisibility.mockImplementationOnce(async () => {
    comments.list.mockResolvedValue({
      comments: threads,
      commentCount: 4,
      commentVersion: 'after',
    });
    throw new ORPCError('COMMENTS_CHANGED', { defined: true, status: 409 });
  });
  await apply();
  expect(alertText()).toContain('コメントや返信が変わったため');
  expect(document.body.textContent).toContain('コメント 4 件も見えるようになります。');
  await click(button('キャンセル'));
  expect(chosen()).toEqual(['指定した人だけ']);
  expect(alertText()).toBeUndefined();
});

it('保存時にコメントが変わり、読み直せなければ、再読み込みに成功するまで反映できない', async () => {
  await showDraft(restricted(hanako));
  await choosePublic();
  api.changeVisibility.mockImplementationOnce(async () => {
    comments.list.mockRejectedValue(lost);
    throw new ORPCError('COMMENTS_CHANGED', { defined: true, status: 409 });
  });
  await apply();
  expect(alertText()).toContain('「再読み込み」を押してください');
  await click(button('再読み込み'));
  expect(button('変更を反映')?.getAttribute('aria-disabled')).toBe('true');
  await apply();
  expect(api.changeVisibility).toHaveBeenCalledTimes(1);

  comments.list.mockResolvedValue({ comments: threads, commentCount: 4, commentVersion: 'after' });
  await click(button('再読み込み'));
  expect(document.body.textContent).toContain('コメント 4 件も見えるようになります。');
  api.changeVisibility.mockResolvedValue({ visibility: 'public', readers: [], coEditors: [] });
  await apply();
  expect(api.changeVisibility).toHaveBeenLastCalledWith(
    expect.objectContaining({ expectedCommentVersion: 'after' }),
  );
  expect(statusText()).toContain('公開にしました');
});

it('見せたあとにコメントが付いていたら、反映せずに新しい件数を見せ、確かめてからもう一度反映できる', async () => {
  await choosePublic();
  expect(document.body.textContent).toContain('コメントはありません。');
  comments.list.mockResolvedValue({ comments: threads, commentCount: 4, commentVersion: 'four' });
  await apply();
  expect(api.changeVisibility).not.toHaveBeenCalled();
  expect(alertText()).toContain('コメントや返信が変わったため、変更を反映していません。');
  // 中身も確かめられるよう、ページのコメントの一覧も読み直す
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(document.body.textContent).toContain('コメント 4 件も見えるようになります。');
  api.changeVisibility.mockResolvedValue({ visibility: 'public', readers: [], coEditors: [] });
  await apply();
  expect(api.changeVisibility).toHaveBeenCalledTimes(1);
  expect(statusText()).toBe('公開にしました。ログインした人は全員読めます。');
});

it('読み直せずにもう一度押したときも、確認済みのコメントと保存時に照合する', async () => {
  comments.list.mockResolvedValue({ comments: threads, commentCount: 4, commentVersion: 'before' });
  await choosePublic();
  comments.list.mockRejectedValue(lost);
  await apply();
  expect(api.changeVisibility).not.toHaveBeenCalled();
  expect(alertText()).toContain('確認できなかったため、変更を反映していません。');
  api.changeVisibility.mockResolvedValue({ visibility: 'public', readers: [], coEditors: [] });
  await apply();
  expect(api.changeVisibility).toHaveBeenCalledWith(
    expect.objectContaining({ expectedCommentVersion: 'before' }),
  );
  expect(api.changeVisibility).toHaveBeenCalledTimes(1);
});

it('全員に公開すると、前に公開していたときの版も変更履歴に戻ることを知らせる。指定した人には見えないので出さない', async () => {
  const text = 'バージョンがあれば、変更履歴からまた読めるようになります。';
  await showDraft(restricted());
  await choosePublic();
  // 版が 1 つなら、前に見せた版はない
  expect(document.body.textContent).not.toContain(text);
  await show({ visibility: 'restricted', people: { readers: [], coEditors: [] } }, 2);
  await choosePublic();
  expect(document.body.textContent).toContain(text);
  expect(linkTo('変更履歴')).toBe('/notes/n-1/revisions');
  users.list.mockResolvedValue({ users: [taro] });
  await choose('指定した人だけ');
  await search('taro');
  await click(document.querySelector('[role=option]'));
  expect(document.body.textContent).toContain('見えるようになるのは、バージョン 2');
  expect(document.body.textContent).not.toContain(text);
});

it('下書きだけが変わっていても反映しない。止めたわけは、続けて人を選んでも残り、キャンセルで消える', async () => {
  users.list.mockResolvedValue({ users: [hanako, taro] });
  await showDraft(restricted());
  const pick = async (name: string) => {
    await search(name);
    await click(options()[0]);
  };
  await pick('hanako');
  api.getDraft.mockResolvedValue({ hasUnpublishedChanges: true });
  await apply();
  const moved = /^下書きが変わったため/;
  expect(alertText()).toMatch(moved);
  await pick('taro');
  expect(people()).toHaveLength(2);
  expect(alertText()).toMatch(moved);
  await click(button('キャンセル'));
  expect(alertText()).toBeUndefined();
  expect(api.changeVisibility).not.toHaveBeenCalled();
});

it('反映する直前に読み直している間は、もう一度押しても、選び直しても、キャンセルしても何も起きず、1 回だけ送る', async () => {
  await choosePublic();
  let finish = (_: unknown) => {};
  comments.list.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  api.changeVisibility.mockResolvedValue({ visibility: 'public', readers: [], coEditors: [] });
  await apply();
  await click(button('反映中…'));
  await choose('指定した人だけ');
  await click(button('キャンセル'));
  expect(chosen()).toEqual(['公開']);
  expect(api.changeVisibility).not.toHaveBeenCalled();
  await act(async () => finish({ comments: [], commentCount: 0, commentVersion: 'empty' }));
  expect(api.changeVisibility).toHaveBeenCalledTimes(1);
  expect(statusText()).toBe('公開にしました。ログインした人は全員読めます。');
});

it('変えられたか分からないあとの読み直しで止めても、分からないままにして、元に戻させない', async () => {
  api.changeVisibility.mockImplementationOnce(async () => {
    api.getDraft.mockRejectedValueOnce(lost);
    throw lost;
  });
  await applyPublic();
  comments.list.mockResolvedValue({ comments: threads, commentCount: 4, commentVersion: 'four' });
  await apply();
  expect(api.changeVisibility).toHaveBeenCalledTimes(1);
  expect(document.body.textContent).toContain('コメントや返信が変わったため');
  expect(document.body.textContent).toContain('変更できたかどうかを確認できませんでした');
  expect(button('キャンセル')).toBeUndefined();
});

/** 同じ画面のまま、サーバーから新しい値が届く（router.refresh）。show と違って作り直さない */
const arrive = (visibility: Initial['visibility']) =>
  act(async () =>
    root.render(
      <WithMessages>
        <VisibilityControl
          id="n-1"
          initial={{ visibility, people: { readers: [], coEditors: [] } }}
          publishedRevision={1}
        />
      </WithMessages>,
    ),
  );

it('選んでいる間に、ほかの画面で変わった公開範囲が届いたら、選んだものを捨てたわけを出す', async () => {
  await choosePublic();
  await arrive('restricted');
  expect(chosen()).toEqual(['指定した人だけ']);
  expect(button('変更を反映')).toBeUndefined();
  expect(alertText()).toContain('ほかの画面で公開範囲');
});

it('変えられたか分からないあとに、いまの公開範囲が届いたら、変わっていたかを知らせる', async () => {
  const lose = () =>
    api.changeVisibility.mockImplementationOnce(async () => {
      api.getDraft.mockRejectedValueOnce(lost);
      throw lost;
    });
  lose();
  await applyPublic();
  await arrive('public');
  expect(statusText()).toBe('公開にしました。ログインした人は全員読めます。');
  expect(alertText()).toBeUndefined();

  lose();
  await choose('非公開');
  await apply();
  await arrive('restricted');
  expect(chosen()).toEqual(['指定した人だけ']);
  expect(alertText()).toContain('変更を反映していません');
  // 変えたのはこの画面かもしれない
  expect(alertText()).not.toContain('ほかの画面');
});

it('反映する直前の読み直しの間に公開範囲も変わっていたら、次に広げるときに前の結果を見せない', async () => {
  await choosePublic();
  let finish = (_: unknown) => {};
  comments.list.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  await apply();
  await arrive('public');
  await act(async () => finish({ comments: threads, commentCount: 4, commentVersion: 'four' }));
  expect(api.changeVisibility).not.toHaveBeenCalled();
  await arrive('private');
  comments.list.mockReturnValueOnce(new Promise(() => {}));
  await choosePublic();
  expect(document.body.textContent).toContain('コメントと下書きを確認中…');
  expect(document.body.textContent).not.toContain('コメント 4 件');
});

it('「再読み込み」の途中でキャンセルしたら、次に広げるときに、その結果を見せない', async () => {
  comments.list.mockRejectedValueOnce(lost);
  await choosePublic();
  let finish = (_: unknown) => {};
  comments.list.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  await click(button('再読み込み'));
  await click(button('キャンセル'));
  comments.list.mockReturnValueOnce(new Promise(() => {}));
  await choosePublic();
  await act(async () => finish({ comments: threads, commentCount: 4, commentVersion: 'four' }));
  expect(document.body.textContent).toContain('コメントと下書きを確認中…');
  expect(document.body.textContent).not.toContain('コメント 4 件');
});

const secretsFound = (line = 3) =>
  new ORPCError('SECRETS_FOUND', {
    defined: true,
    status: 422,
    data: {
      secrets: {
        findings: [
          {
            ruleId: 'github-pat',
            description: 'GitHub のトークン',
            place: 'body',
            revision: null,
            line,
            excerpt: 'ghp_…',
          },
        ],
        complete: true,
      },
    },
  });
const sentConfirm = () => api.changeVisibility.mock.calls.map(([input]) => input.confirmSecrets);

it('見せる版に秘密情報があって止められたら、見つけた所を出し、もう一度押すと確かめたことを送る', async () => {
  api.changeVisibility.mockRejectedValueOnce(secretsFound()).mockResolvedValueOnce({
    visibility: 'public',
    readers: [],
    coEditors: [],
  });
  await applyPublic();
  expect(alertText()).toContain('。本文 3 行目（GitHub のトークン）: ghp_…');
  // 押したボタンに残すと、Enter を押したままで確かめたことになる
  expect(document.activeElement?.getAttribute('role')).toBe('alert');
  // 選んだものは残り、まだ変わっていない
  expect(chosen()).toEqual(['公開']);
  expect(statusText()).toBe(PENDING);
  expect(button('変更を反映')).toBeUndefined();

  await click(button('確認して変更を反映'));
  expect(sentConfirm()).toEqual([undefined, true]);
  expect(statusText()).toBe('公開にしました。ログインした人は全員読めます。');
  expect(alertText()).toBeUndefined();
});

it('公開にするときに調べきれなければ、以前のバージョンも確認するように知らせる', async () => {
  api.changeVisibility.mockRejectedValueOnce(
    new ORPCError('SECRETS_FOUND', {
      defined: true,
      status: 422,
      data: { secrets: { findings: [], complete: false } },
    }),
  );
  await applyPublic();
  expect(alertText()).toContain('以前のバージョンも含めて、ほかの人に見せてよいか');
});

it('秘密情報を見たあとに選び直すか、公開中の版が替わったら、確かめたことにしない', async () => {
  api.changeVisibility.mockRejectedValue(secretsFound());
  const initial: Initial = { visibility: 'private', people: { readers: [], coEditors: [] } };
  await show(initial);
  await applyPublic();
  await click(button('キャンセル'));
  expect(alertText()).toBeUndefined();
  await applyPublic();
  expect(alertText()).toContain('3 行目');

  // ほかの画面で公開し直し、ページが読み直された
  await show(initial, 2);
  expect(alertText()).toBeUndefined();
  await apply();
  expect(sentConfirm()).toEqual([undefined, undefined, undefined]);
  expect(api.changeVisibility.mock.lastCall?.[0].publishedRevision).toBe(2);
});
