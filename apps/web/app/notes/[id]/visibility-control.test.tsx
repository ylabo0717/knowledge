// @vitest-environment jsdom

import { ORPCError } from '@orpc/client';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages } from '../../../i18n/testing';

const api = vi.hoisted(() => ({
  changeVisibility: vi.fn(),
  getDraft: vi.fn(),
  addReader: vi.fn(),
  removeReader: vi.fn(),
  addCoEditor: vi.fn(),
  removeCoEditor: vi.fn(),
}));
const users = vi.hoisted(() => ({ list: vi.fn() }));
vi.mock('../../../lib/api', () => ({ browserApi: { notes: api, users } }));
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
  for (const mock of [...Object.values(api), users.list, refresh]) mock.mockReset();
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

it('変えられたら、応答の公開範囲を出す', async () => {
  api.changeVisibility.mockResolvedValue({ visibility: 'public', readers: [], coEditors: [] });
  await choosePublic();
  expect(chosen()).toEqual(['公開']);
  expect(statusText()).toBe('公開にしました。ログインした人は全員読めます。');
  expect(refresh).toHaveBeenCalledTimes(1);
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
    expect(statusText()).toContain('未公開');
    expect(statusText()).not.toMatch(/読め(ます|る)/);
  }
});

it('応答だけが届かず、変わっていたら、いまの公開範囲を出す（公開なのに非公開と見せない）', async () => {
  api.changeVisibility.mockRejectedValue(lost);
  api.getDraft.mockResolvedValue({ visibility: 'public', readers: [], coEditors: [] });
  await choosePublic();
  expect(api.getDraft).toHaveBeenCalledWith({ id: 'n-1' });
  expect(chosen()).toEqual(['公開']);
  expect(statusText()).toBe('公開にしました。ログインした人は全員読めます。');
  expect(alertText()).toBeUndefined();
  expect(refresh).toHaveBeenCalledTimes(1);
});

it('届かず、変わっていなければ、前の公開範囲に戻して知らせる', async () => {
  api.changeVisibility.mockRejectedValue(lost);
  api.getDraft.mockResolvedValue({ visibility: 'private', readers: [], coEditors: [] });
  await choosePublic();
  expect(chosen()).toEqual(['非公開']);
  expect(alertText()).toBe('公開範囲を変更できませんでした。もう一度試してください。');
  // ほかの画面で変わっていたときも、「非公開」の印をいまの公開範囲に合わせる
  expect(refresh).toHaveBeenCalledTimes(1);
});

it('届かず、読み直しもできなければ、どちらも選ばずに知らせる。選び直せば変えられる', async () => {
  api.changeVisibility.mockRejectedValueOnce(lost);
  api.getDraft.mockRejectedValue(lost);
  await choosePublic();
  expect(chosen()).toEqual([]);
  expect(alertText()).toBe(
    '公開範囲を変更できたかどうかを確認できませんでした。通信状況を確認して、もう一度選んでください。',
  );
  api.changeVisibility.mockResolvedValue({ visibility: 'public', readers: [], coEditors: [] });
  await choosePublic();
  expect(chosen()).toEqual(['公開']);
  expect(alertText()).toBeUndefined();
});

it('変えられたか分からないあとに、もう一度送って届かなければ、読み直せた公開範囲を出す', async () => {
  api.changeVisibility.mockRejectedValue(lost);
  api.getDraft.mockRejectedValueOnce(lost);
  await choosePublic();
  expect(chosen()).toEqual([]);
  api.getDraft.mockResolvedValue({ visibility: 'private', readers: [], coEditors: [] });
  await choosePublic();
  expect(chosen()).toEqual(['非公開']);
});

it('変えられたか分からないあとに、もう一度送って断られたら、どちらも選ばないままわけを出す', async () => {
  api.changeVisibility.mockRejectedValueOnce(lost);
  api.getDraft.mockRejectedValueOnce(lost);
  await choosePublic();
  api.changeVisibility.mockRejectedValueOnce(
    new ORPCError('FORBIDDEN', { defined: true, status: 403 }),
  );
  await choosePublic();
  expect(chosen()).toEqual([]);
  expect(alertText()).toBeTruthy();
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
const click = (element: Element | undefined | null) =>
  act(async () =>
    element?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })),
  );

it('「指定した人だけ」を選ぶと、読める人の一覧と足す欄を出す。ほかの公開範囲では出さない', async () => {
  expect(input()).toBeNull();
  api.changeVisibility.mockResolvedValue(restricted());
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
  api.addReader.mockResolvedValue(restricted(hanako, taro));
  await click(options()[0]);
  expect(api.addReader).toHaveBeenCalledWith({ id: 'n-1', handle: 'hanako', publishedRevision: 1 });
  expect(people()).toEqual(['花花子 @hanako', '太太郎 @taro']);
  expect(input()?.value).toBe('');
});

it('× で外し、フォーカスを次の人の × へ、だれもいなくなれば足す欄へ移す', async () => {
  await showDraft(restricted(hanako, taro));
  const remove = (name: string) =>
    document.querySelector<HTMLButtonElement>(`button[aria-label="${name}さんを外す"]`);
  api.removeReader.mockResolvedValueOnce(restricted(taro));
  remove('花子')?.focus();
  await click(remove('花子'));
  expect(api.removeReader).toHaveBeenCalledWith({ id: 'n-1', handle: 'hanako' });
  expect(people()).toEqual(['太太郎 @taro']);
  expect(document.activeElement).toBe(remove('太郎'));
  api.removeReader.mockResolvedValueOnce(restricted());
  await click(remove('太郎'));
  expect(document.activeElement).toBe(input());
});

it('保存を待つ間に続けて選んだ人と外した人も、取りこぼさずに順に送る', async () => {
  await showDraft(restricted(taro));
  users.list.mockResolvedValue({ users: [hanako] });
  let answer = (_: ReturnType<typeof restricted>) => {};
  api.removeReader.mockReturnValueOnce(
    new Promise((resolve) => {
      answer = resolve;
    }),
  );
  await click(document.querySelector('li button'));
  // 返る前にもう一度押しても、外すのは 1 回だけ
  await click(document.querySelector('li button'));
  await search('花');
  await click(options()[0]);
  expect(api.addReader).not.toHaveBeenCalled();

  api.addReader.mockResolvedValue(restricted(hanako));
  await act(async () => answer(restricted()));
  expect(api.removeReader).toHaveBeenCalledOnce();
  expect(api.addReader).toHaveBeenCalledWith({ id: 'n-1', handle: 'hanako', publishedRevision: 1 });
  expect(people()).toEqual(['花花子 @hanako']);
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

it('外した応答だけが届かなければ、いまの下書きを読み直して、読めなくなったかどうかを見せる', async () => {
  await showDraft(restricted(hanako));
  api.removeReader.mockRejectedValue(lost);
  api.getDraft.mockResolvedValueOnce(restricted());
  const remove = () => click(document.querySelector('li button'));
  await remove();
  expect(people()).toEqual([]);
  expect(alertText()).toBeUndefined();

  await showDraft(restricted(hanako, taro));
  api.getDraft.mockRejectedValueOnce(lost);
  await remove();
  // 外せたと分からないあいだは、まだ読めるものとして見せる
  expect(people()).toEqual(['花花子 @hanako', '太太郎 @taro']);
  expect(alertText()).toContain('読める人を変更できたかどうかを確認できませんでした');
  expect(chosen()).toEqual(['指定した人だけ']);
});

it('足す間に、ほかの画面で公開範囲が変わっていたら、足さずにいまの公開範囲を出す', async () => {
  await showDraft(restricted());
  users.list.mockResolvedValue({ users: [hanako] });
  await search('a');
  api.addReader.mockRejectedValue(
    new ORPCError('PUBLISH_TARGET_CHANGED', {
      defined: true,
      status: 409,
      data: { current: { visibility: 'public', readers: [], coEditors: [] } },
    }),
  );
  await click(options()[0]);
  expect(chosen()).toEqual(['公開']);
  expect(input()).toBeNull();
  expect(alertText()).toContain('読める人は変更していません');
  expect(alertText()).not.toContain('公開範囲は変更していません');
});

it('外す前に、ほかの画面で公開に変わっていたら、成功が返っても外せたように見せず、いまの公開範囲を知らせる', async () => {
  const now = { visibility: 'public', readers: [], coEditors: [] };
  const remove = async () => {
    await showDraft(restricted(hanako));
    await click(document.querySelector('li button'));
    expect(chosen()).toEqual(['公開']);
    expect(alertText()).toContain('読める人は変更していません');
  };
  api.removeReader.mockResolvedValueOnce(now);
  await remove();
  // 応答だけが届かず、読み直して分かったときも同じ
  api.removeReader.mockRejectedValueOnce(lost);
  api.getDraft.mockResolvedValueOnce(now);
  await remove();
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

it('非公開では共同編集者の欄を出さない。非公開に変えて公開に戻すと、一覧は空になる', async () => {
  await showDraft(open(hanako));
  api.changeVisibility.mockResolvedValue({ visibility: 'private', readers: [], coEditors: [] });
  await choose('非公開');
  expect(picker('共同編集者')).toBeNull();
  api.changeVisibility.mockResolvedValue(open());
  await choosePublic();
  expect(summary()).toBe('共同編集者: なし');
});

it('公開範囲を変える応答を待つ間も、残る共同編集者を消して見せない', async () => {
  await showDraft(open(hanako));
  api.changeVisibility.mockReturnValue(new Promise(() => {}));
  await choose('指定した人だけ');
  expect(people('共同編集者')).toEqual(['花花子 @hanako']);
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
  for (const visibility of ['restricted', 'public'] as const) {
    await show({ visibility, people: null });
    expect(alertText()).toContain('読める人と共同編集者を読み込めませんでした');
    expect(document.body.textContent).not.toContain('まだ誰も');
    expect(summary()).toBeUndefined();
  }
});

it('読める人と共同編集者を続けて変えても、1 つずつ順に送り、どれも取りこぼさない', async () => {
  const shown = (readers: (typeof hanako)[], coEditors: (typeof hanako)[]) => ({
    visibility: 'restricted' as const,
    readers,
    coEditors,
  });
  await showDraft(shown([hanako, taro], [hanako]));
  const answers: ((draft: ReturnType<typeof shown>) => void)[] = [];
  const pending = () => new Promise((resolve) => answers.push(resolve));
  api.removeReader.mockImplementation(pending);
  api.removeCoEditor.mockImplementation(pending);
  const answer = (draft: ReturnType<typeof shown>) => act(async () => answers.shift()?.(draft));
  const remove = (title: string, nth: number) =>
    click(picker(title)?.querySelectorAll('li button')[nth]);

  await remove('指定読者', 0);
  await remove('指定読者', 1);
  await remove('共同編集者', 0);
  expect(answers).toHaveLength(1);
  await answer(shown([taro], [hanako]));
  expect(answers).toHaveLength(1);
  await answer(shown([], [hanako]));
  expect(answers).toHaveLength(1);
  await answer(shown([], []));
  expect(answers).toHaveLength(0);
  expect(api.removeReader).toHaveBeenCalledTimes(2);
  expect(api.removeCoEditor).toHaveBeenCalledTimes(1);
  expect([people(), people('共同編集者')]).toEqual([[], []]);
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
  api.addReader.mockResolvedValue(restricted(taro));
  await click(options()[1]);
  expect(api.addReader).toHaveBeenCalledWith({ id: 'n-1', handle: 'taro', publishedRevision: 1 });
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
  api.removeReader.mockResolvedValue({ ...restricted(), coEditors: [hanako] });
  await click(picker('指定読者')?.querySelector('button'));
  expect(audience()).toContain('花子 @hanako共同編集者');
  expect(document.body.textContent).not.toContain('まだ誰も指定していません');
});

it('無効な共同編集者しかいないとき、空の内訳を出さない', async () => {
  await showDraft({ ...restricted(), coEditors: [{ ...hanako, disabled: true }] });
  expect(document.querySelector('[aria-label="公開先の内訳"]')).toBeNull();
  expect(people('共同編集者')).toHaveLength(1);
});
