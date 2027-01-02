// @vitest-environment jsdom

import { ORPCError } from '@orpc/client';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WithMessages } from '../../../i18n/testing';
import type { SiteSettings } from '../../../lib/api';

/** 送った要求と、順に返す応答 */
const api = vi.hoisted(() => ({
  sent: [] as unknown[],
  answers: [] as (() => Promise<unknown>)[],
}));
vi.mock('../../../lib/api', () => ({
  browserApi: {
    admin: {
      settings: {
        update: (input: unknown) => {
          api.sent.push(input);
          const answer = api.answers.shift();
          if (answer === undefined) throw new Error('応答を用意していない');
          return answer();
        },
      },
    },
  },
}));

const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));

import { SettingsForm } from './settings-form';

const zones = [
  { value: 'America/New_York', label: 'America/New_York（米国東部時間）' },
  { value: 'Asia/Tokyo', label: 'Asia/Tokyo（日本時間）' },
];

let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  api.sent = [];
  api.answers = [];
  refresh.mockClear();
  const container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

const settingsOf = (...searchParaphrases: string[][]): SiteSettings => ({
  timeZone: 'Asia/Tokyo',
  defaultEditorMode: 'live',
  searchParaphrases,
  fileMaxMib: 100,
  uploadQuotaGib: null,
  showProfileEmail: false,
  linkCards: true,
  linkCardExcludedHosts: [],
});
const opened = settingsOf(['見積', '見積り']);
const others: SiteSettings = {
  timeZone: 'Asia/Tokyo',
  defaultEditorMode: 'source',
  searchParaphrases: [
    ['見積', '見積り'],
    ['稟議', '決裁'],
  ],
  fileMaxMib: 200,
  uploadQuotaGib: null,
  showProfileEmail: false,
  linkCards: true,
  linkCardExcludedHosts: [],
};

const show = (form: ReactNode) => act(async () => root.render(<WithMessages>{form}</WithMessages>));
const textarea = (name = 'searchParaphrases') => {
  const found = document.querySelector<HTMLTextAreaElement>(`[name=${name}]`);
  if (found === null) throw new Error(`${name} の欄がない`);
  return found;
};
const type = (value: string, name?: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
      textarea(name),
      value,
    );
    textarea(name).dispatchEvent(new Event('input', { bubbles: true }));
  });
const save = () => act(async () => textarea().form?.requestSubmit());
const text = () => document.body.textContent;
const alertText = () => document.querySelector('[role=alert]')?.textContent;

const accept = (settings: SiteSettings) => async () => settings;
const conflict = (current: SiteSettings) => async () => {
  throw new ORPCError('CONFLICT', { defined: true, status: 409, data: { current } });
};
const lost = async () => {
  throw new TypeError('Failed to fetch');
};

describe('SettingsForm', () => {
  it('開いたときの全体設定を一緒に送り、続けて保存するときは保存した設定をもとにする', async () => {
    const [first, second] = [settingsOf(['PC', 'パソコン']), settingsOf(['重い', '遅い'])];
    api.answers = [accept(first), accept(second)];
    await show(<SettingsForm zones={zones} initial={opened} />);
    await type('PC、パソコン');
    await save();
    await type('重い、遅い');
    await save();
    expect(api.sent).toEqual([
      { ...first, base: opened },
      { ...second, base: first },
    ]);
    expect(text()).toContain('保存しました');
  });

  it('利用状況から足しに来た言い換えは欄にだけ入れ、もとの設定には足さない', async () => {
    const draft = settingsOf(['見積', '見積り'], ['有休', '有給']);
    api.answers = [accept(draft)];
    await show(<SettingsForm zones={zones} initial={opened} draft={draft} />);
    expect(textarea().value).toBe('見積、見積り\n有休、有給');
    await save();
    expect(api.sent).toEqual([{ ...draft, base: opened }]);
  });

  it('ほかの画面が先に変えていたら、書いたものを残して最新の設定を見せ、もう一度保存すると、見せた設定をもとに上書きする', async () => {
    const mine = settingsOf(['見積', '見積り'], ['PC', 'パソコン']);
    api.answers = [conflict(others), accept(mine)];
    await show(<SettingsForm zones={zones} initial={opened} />);
    await type('見積、見積り\nPC、パソコン');
    await save();
    expect(text()).not.toContain('保存しました');
    expect(alertText()).toContain('保存していません');
    expect(text()).toContain('稟議、決裁');
    expect(text()).toContain('記法を常に表示');
    expect(textarea().value).toBe('見積、見積り\nPC、パソコン');

    await save();
    expect(api.sent[1]).toEqual({ ...mine, base: others });
    expect(text()).toContain('保存しました');
    expect(text()).not.toContain('稟議、決裁');
  });

  it('画像でないファイルの上限を変えて保存し、ほかの画面が先に変えていたら最新の上限も見せる', async () => {
    const mine = { ...opened, fileMaxMib: 300 };
    api.answers = [conflict(others), accept(mine)];
    await show(<SettingsForm zones={zones} initial={opened} />);
    const limit = document.querySelector<HTMLInputElement>('[name=fileMaxMib]');
    if (limit === null) throw new Error('上限の欄がない');
    expect(limit.value).toBe('100');
    limit.value = '300';
    await save();
    expect(api.sent[0]).toEqual({ ...mine, base: opened });
    expect(document.querySelector('dl')?.textContent).toContain('200');
    await save();
    expect(api.sent[1]).toEqual({ ...mine, base: others });
    expect(text()).toContain('保存しました');
  });

  it('保存の応答が届かず、その後に公開範囲だけ変わっていたら上書きしない', async () => {
    const first = settingsOf(['見積', '見積り'], ['PC', 'パソコン']);
    api.answers = [lost, conflict({ ...first, showProfileEmail: true })];
    await show(<SettingsForm zones={zones} initial={opened} />);
    await type('見積、見積り\nPC、パソコン');
    await save();
    await type('重い、遅い');
    await save();
    expect(api.sent).toHaveLength(2);
    expect(document.querySelector('dl')?.textContent).toContain('ログインした全員');
    expect(alertText()).toContain('保存していません');
  });

  it('メールアドレスの公開設定を読み込み、ほかの項目を保存しても維持する', async () => {
    const shared = { ...opened, showProfileEmail: true };
    const changed = { ...shared, fileMaxMib: 300 };
    api.answers = [accept(changed)];
    await show(<SettingsForm zones={zones} initial={shared} />);
    expect(text()).toContain('ログインした全員');
    const limit = document.querySelector<HTMLInputElement>('[name=fileMaxMib]');
    if (limit === null) throw new Error('上限の欄がない');
    limit.value = '300';
    await save();
    expect(api.sent).toEqual([{ ...changed, base: shared }]);
  });

  it.each([
    [true, 'カードで表示'],
    [false, 'URL のまま表示'],
  ])(
    'リンクのカードの設定（%s）を読み込み、ほかの項目を保存しても維持する',
    async (linkCards, shown) => {
      const initial = { ...opened, linkCards };
      const changed = { ...initial, fileMaxMib: 300 };
      api.answers = [conflict({ ...initial, linkCards: !linkCards }), accept(changed)];
      await show(<SettingsForm zones={zones} initial={initial} />);
      expect(text()).toContain(shown);
      const limit = document.querySelector<HTMLInputElement>('[name=fileMaxMib]');
      if (limit === null) throw new Error('上限の欄がない');
      limit.value = '300';
      await save();
      expect(api.sent[0]).toEqual({ ...changed, base: initial });
      expect(document.querySelector('dl')?.textContent).toContain(
        linkCards ? 'URL のまま表示' : 'カードで表示',
      );
    },
  );

  it('カードにしないサイトを 1 行に 1 つ書いて保存し、ほかの画面が先に変えていたら、書いたものを残して最新のサイトも見せる', async () => {
    const initial = { ...opened, linkCardExcludedHosts: ['a.example'] };
    const mine = { ...opened, linkCardExcludedHosts: ['a.example', 'b.example'] };
    const theirs = { ...opened, linkCardExcludedHosts: ['a.example', 'c.example'] };
    api.answers = [conflict(theirs), accept(mine)];
    await show(<SettingsForm zones={zones} initial={initial} />);
    expect(textarea('linkCardExcludedHosts').value).toBe('a.example');
    const written = 'a.example\n\nhttps://B.example/posts/1\n';
    await type(written, 'linkCardExcludedHosts');
    await save();
    expect(api.sent[0]).toEqual({ ...mine, base: initial });
    expect(document.querySelector('dl')?.textContent).toContain('a.example\nc.example');
    expect(textarea('linkCardExcludedHosts').value).toBe(written);
    await save();
    expect(api.sent[1]).toEqual({ ...mine, base: theirs });
    expect(text()).toContain('保存しました');
  });

  it.each([
    ['a.example\n*.b.example', '「*.b.example」'],
    [Array.from({ length: 101 }, (_, i) => `${i}.example`).join('\n'), '100 件まで'],
  ])('カードにしないサイトの形が違うか多すぎれば、わけを知らせて送らない', async (value, why) => {
    await show(<SettingsForm zones={zones} initial={opened} />);
    await type(value, 'linkCardExcludedHosts');
    await save();
    expect(api.sent).toEqual([]);
    expect(alertText()).toContain(why);
  });

  it('最新の設定にカードにしないサイトがなければ、ないと分かるように見せる', async () => {
    api.answers = [conflict(settingsOf(['稟議', '決裁']))];
    await show(
      <SettingsForm zones={zones} initial={{ ...opened, linkCardExcludedHosts: ['a.example'] }} />,
    );
    await save();
    expect(document.querySelector('dl')?.textContent).toContain('カードにしないサイトなし');
  });

  it('1 人あたりの合計の上限は、入れた値を数で送り、空欄なら上限なしで送る', async () => {
    const limited = { ...opened, uploadQuotaGib: 5 };
    api.answers = [accept(limited), conflict({ ...opened, uploadQuotaGib: 7 }), accept(opened)];
    await show(<SettingsForm zones={zones} initial={opened} />);
    const quota = document.querySelector<HTMLInputElement>('[name=uploadQuotaGib]');
    if (quota === null) throw new Error('合計の上限の欄がない');
    expect(quota.value).toBe('');
    quota.value = '5';
    await save();
    expect(api.sent[0]).toEqual({ ...limited, base: opened });

    quota.value = '';
    await save();
    expect(api.sent[1]).toEqual({ ...opened, base: limited });
    expect(document.querySelector('dl')?.textContent).toContain('7');
    await save();
    expect(text()).toContain('保存しました');
  });

  it('ほかの画面が先に合計の上限をなくしていたら、上限なしと見せる', async () => {
    const limited = { ...opened, uploadQuotaGib: 5 };
    api.answers = [conflict(opened)];
    await show(<SettingsForm zones={zones} initial={limited} />);
    expect(document.querySelector<HTMLInputElement>('[name=uploadQuotaGib]')?.value).toBe('5');
    await save();
    expect(document.querySelector('dl')?.textContent).toContain('上限なし');
  });

  it('最新の設定に言い換えがなければ、ないと分かるように見せる', async () => {
    api.answers = [conflict(settingsOf())];
    await show(<SettingsForm zones={zones} initial={opened} />);
    await type('PC、パソコン');
    await save();
    expect(text()).toContain('登録なし');
  });

  it('応答だけが届かなかった自分の保存とは食い違いにせず、それをもとに送り直す', async () => {
    const [first, second] = [settingsOf(['PC', 'パソコン']), settingsOf(['重い', '遅い'])];
    api.answers = [lost, conflict(first), accept(second)];
    await show(<SettingsForm zones={zones} initial={opened} />);
    await type('PC、パソコン');
    await save();
    expect(alertText()).toContain('保存できませんでした');
    await type('重い、遅い');
    await save();
    expect(api.sent.slice(1)).toEqual([
      { ...second, base: opened },
      { ...second, base: first },
    ]);
    expect(text()).toContain('保存しました');
  });

  const firstLost = settingsOf(['PC', 'パソコン']);
  const secondLost = settingsOf(['重い', '遅い']);
  it.each([
    [1, firstLost, secondLost],
    [2, secondLost, firstLost],
  ] as const)(
    '応答を2度失い、%i回目の設定から自動で送り直す間に別の管理者が変更したら止まる',
    async (_, current, changed) => {
      const mine = settingsOf(['有休', '有給']);
      api.answers = [lost, lost, conflict(current), conflict(changed), accept(mine)];
      await show(<SettingsForm zones={zones} initial={opened} />);
      for (const input of ['PC、パソコン', '重い、遅い', '有休、有給']) {
        await type(input);
        await save();
      }
      expect(api.sent).toEqual([
        { ...firstLost, base: opened },
        { ...secondLost, base: opened },
        { ...mine, base: opened },
        { ...mine, base: current },
      ]);
      expect(alertText()).toContain('保存していません');
      expect(textarea().value).toBe('有休、有給');
      await save();
      expect(api.sent[4]).toEqual({ ...mine, base: changed });
      expect(text()).toContain('保存しました');
    },
  );

  it.each([
    ['保存できた', accept(settingsOf(['重い', '遅い']))],
    ['ほかの画面の変更だと知らせた', conflict(settingsOf(['稟議', '決裁']))],
  ])(
    '応答の届かなかった保存のあとに%sら、あとでほかの管理者が同じ設定にしても、自分の保存と取り違えて上書きしない',
    async (_, settled) => {
      const first = settingsOf(['PC', 'パソコン']);
      api.answers = [lost, settled, conflict(first)];
      await show(<SettingsForm zones={zones} initial={opened} />);
      await type('PC、パソコン');
      await save();
      await type('重い、遅い');
      await save();
      await type('有休、有給');
      await save();
      expect(api.sent).toHaveLength(3);
      expect(alertText()).toContain('保存していません');
      expect(text()).toContain('PC、パソコン');
    },
  );

  describe('時間帯', () => {
    const zoneInput = () => document.querySelector<HTMLInputElement>('input[role=combobox]');
    const typeZone = (value: string) =>
      act(async () => {
        const input = zoneInput();
        if (input === null) throw new Error('時間帯の欄がない');
        input.focus();
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
          input,
          value,
        );
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
    const options = () => [...document.querySelectorAll('[role=option]')];

    it('呼び名の一部を打って選び、保存したら、ほかの所の日時も出し直す', async () => {
      const saved = { ...opened, timeZone: 'America/New_York' };
      api.answers = [accept(saved)];
      await show(<SettingsForm zones={zones} initial={opened} />);
      expect(zoneInput()?.value).toBe('Asia/Tokyo（日本時間）');
      await typeZone('東部');
      expect(options().map((option) => option.textContent)).toEqual([
        'America/New_York（米国東部時間）',
      ]);
      await act(async () => (options()[0] as HTMLElement).click());
      await save();
      expect(api.sent).toEqual([{ ...saved, base: opened }]);
      expect(text()).toContain('保存しました');
      expect(refresh).toHaveBeenCalledOnce();
    });

    it('変えずに保存したら、出し直さない', async () => {
      api.answers = [accept(opened)];
      await show(<SettingsForm zones={zones} initial={opened} />);
      await save();
      expect(api.sent).toEqual([{ ...opened, base: opened }]);
      expect(refresh).not.toHaveBeenCalled();
    });

    it('欄を空にしたら、選ぶように知らせて送らない', async () => {
      await show(<SettingsForm zones={zones} initial={opened} />);
      await typeZone('');
      await save();
      expect(alertText()).toBe('タイムゾーンを一覧から選択してください。');
      expect(api.sent).toEqual([]);
    });
  });
});
