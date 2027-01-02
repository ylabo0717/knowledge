// @vitest-environment jsdom

import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages } from '../../i18n/testing';

const list = vi.hoisted(() => vi.fn<() => Promise<{ tags: { name: string }[] }>>());
const counts = vi.hoisted(() => vi.fn<() => Promise<{ tags: { name: string }[] }>>());
vi.mock('../../lib/api', () => ({
  browserApi: { tags: { list }, me: { notes: { counts } } },
}));

import { TagInput } from './tag-input';

function Tags() {
  const [tags, setTags] = useState(['設計', '運用', '手順']);
  return <TagInput tags={tags} onChange={setTags} />;
}

const known = { tags: ['LLM', 'GitHub Copilot', '設計'].map((name) => ({ name })) };

let root: Root;
beforeEach(async () => {
  list.mockReset().mockResolvedValue(known);
  counts.mockReset().mockResolvedValue({ tags: [] });
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () =>
    root.render(
      <WithMessages>
        <Tags />
      </WithMessages>,
    ),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

it('× でタグを外すと、フォーカスを次のタグの × へ移す。最後のタグなら前の × へ、なくなれば「タグ」のボタンへ移す', async () => {
  const remove = (tag: string) =>
    act(async () =>
      document.querySelector<HTMLElement>(`[aria-label="タグ「${tag}」を外す"]`)?.click(),
    );
  const focused = () => document.activeElement?.getAttribute('aria-label');
  await remove('設計');
  expect(focused()).toBe('タグ「運用」を外す');
  await remove('手順');
  expect(focused()).toBe('タグ「運用」を外す');
  await remove('運用');
  expect(document.activeElement?.textContent).toBe('タグ');
});

/** 「タグ」のボタンで欄を開く */
async function openField(): Promise<HTMLInputElement> {
  await act(async () => document.querySelector<HTMLElement>('[aria-label="タグを追加"]')?.click());
  const field = document.querySelector('input');
  if (field === null) throw new Error('打つ欄が開いていない');
  return field;
}

async function type(field: HTMLInputElement, text: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, text);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

const added = () =>
  [...document.querySelectorAll('ul[aria-label="付けたタグ"] li')].map((li) => li.textContent);

it('空白では確定せず、読点と、欄を離れたときにタグにする。使われているタグの表記にそろえ、付いているタグは候補に出さない', async () => {
  const field = await openField();
  expect([...document.querySelectorAll('option')].map((o) => o.value)).toEqual([
    'LLM',
    'GitHub Copilot',
  ]);
  await type(field, 'github ');
  expect(added()).toEqual(['設計', '運用', '手順']);
  await type(field, 'github copilot、');
  expect(added()).toEqual(['設計', '運用', '手順', 'GitHub Copilot']);
  await type(field, 'llm');
  await act(async () => field.blur());
  expect(added()).toEqual(['設計', '運用', '手順', 'GitHub Copilot', 'LLM']);
});

it('使われているタグの一覧が届く前に確定したタグは、打ったとおりに付け、届いてもそろえ直さない', async () => {
  let arrive = (_: typeof known) => {};
  list.mockReturnValue(
    new Promise((resolve) => {
      arrive = resolve;
    }),
  );
  const field = await openField();
  await type(field, 'llm、');
  await act(async () => arrive(known));
  expect(added()).toEqual(['設計', '運用', '手順', 'llm']);
  await type(field, 'github copilot、');
  expect(added()).toEqual(['設計', '運用', '手順', 'llm', 'GitHub Copilot']);
});

it('使われているタグの一覧を取れなければ打ったとおりに付け、次に欄を開いたときに取り直す', async () => {
  list.mockRejectedValueOnce(new Error('取れない'));
  const field = await openField();
  await type(field, 'llm');
  await act(async () => field.blur());
  expect(added()).toEqual(['設計', '運用', '手順', 'llm']);
  await type(await openField(), 'github copilot、');
  expect(added()).toEqual(['設計', '運用', '手順', 'llm', 'GitHub Copilot']);
});

it('改行の入った文字を貼り付けると、行ごとのタグにする。1 行の文字は、欄に入るだけでタグにしない', async () => {
  const field = await openField();
  const paste = async (text: string) => {
    const event = Object.assign(new Event('paste', { bubbles: true, cancelable: true }), {
      clipboardData: { getData: () => text },
    });
    await act(async () => field.dispatchEvent(event));
    return event.defaultPrevented;
  };
  expect(await paste('GitHub Copilot')).toBe(false);
  expect(added()).toEqual(['設計', '運用', '手順']);
  expect(await paste('GitHub Copilot\nC++\n')).toBe(true);
  expect(added()).toEqual(['設計', '運用', '手順', 'GitHub Copilot', 'C++']);
  expect(field.value).toBe('');
});

async function enter(field: HTMLInputElement) {
  await act(async () =>
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })),
  );
}

it('空白の後の # と ＃ で区切り、名前の途中の空白と末尾の # は残す', async () => {
  const field = await openField();
  await type(field, '#当番 #鍵　＃引継ぎ,GitHub Copilot,C#');
  await enter(field);
  expect(added()).toEqual(['設計', '運用', '手順', '当番', '鍵', '引継ぎ', 'GitHub Copilot', 'C#']);
});

it('上限を超えたタグは欄を離れても残し、付けたタグを外してから編集して追加できる', async () => {
  await act(async () =>
    document.querySelector<HTMLElement>('[aria-label="タグ「運用」を外す"]')?.click(),
  );
  await act(async () =>
    document.querySelector<HTMLElement>('[aria-label="タグ「手順」を外す"]')?.click(),
  );
  const field = await openField();
  const names = Array.from({ length: 17 }, (_, i) => `t${i}`);
  await type(field, names.join(','));
  await enter(field);
  await act(async () => field.blur());
  expect(added()).toEqual(['設計', ...names.slice(0, 15)]);
  expect(document.body.textContent).toContain('15 個を追加');
  expect(document.querySelector('input')?.value).toBe('t15, t16');
  await act(async () =>
    document.querySelector<HTMLElement>('[aria-label="タグ「設計」を外す"]')?.click(),
  );
  expect(document.body.textContent).toContain('15 個を追加');
  await type(field, 't16');
  await enter(field);
  expect(added()).toEqual([...names.slice(0, 15), 't16']);
  expect(document.body.textContent).not.toContain('15 個を追加');
});

it('文字数はタグごとに確かめ、長すぎるタグは入力欄で直せる', async () => {
  const field = await openField();
  const long = 'あ'.repeat(51);
  await type(field, `${long},鍵`);
  await act(async () => field.blur());
  expect(added()).toEqual(['設計', '運用', '手順', '鍵']);
  expect(document.querySelector('input')?.value).toBe(long);
  expect(document.body.textContent).toContain('50 文字まで');
  await type(field, 'あ');
  await enter(field);
  expect(added()).toEqual(['設計', '運用', '手順', '鍵', 'あ']);
  expect(field.value).toBe('');
});

const suggested = () =>
  [...document.querySelectorAll('ul[aria-label="自分がよく付けるタグ"] button')].map(
    (button) => button.textContent,
  );
const suggestion = (tag: string) => {
  const button = document.querySelector<HTMLElement>(`[aria-label="タグ「${tag}」を付ける"]`);
  if (button === null) throw new Error(`候補「${tag}」がない`);
  return button;
};

it('何も打たずに欄を開くと、自分が付けてきたタグのうち付けていないものを並べ、選ぶと付けて打つ欄に戻る。打っているあいだは出さない', async () => {
  counts.mockResolvedValue({ tags: ['議事録', '設計', '週報'].map((name) => ({ name })) });
  const field = await openField();
  expect(suggested()).toEqual(['議事録', '週報']);
  await type(field, '週');
  expect(suggested()).toEqual([]);
  await type(field, '');
  // キーボードで候補へ移っても、欄は畳まない
  await act(async () => suggestion('週報').focus());
  expect(document.querySelector('input')).not.toBeNull();
  await act(async () => suggestion('週報').click());
  expect(added()).toEqual(['設計', '運用', '手順', '週報']);
  expect(suggested()).toEqual(['議事録']);
  expect(document.activeElement).toBe(field);
  // ダブルクリックの 2 回目は、詰まった次の候補に当たっても付けない
  await act(async () =>
    suggestion('議事録').dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 2 })),
  );
  expect(suggested()).toEqual(['議事録']);
  await act(async () => suggestion('議事録').focus());
  await act(async () => suggestion('議事録').blur());
  expect(document.querySelector('input')).toBeNull();
});

it('上限まで付いたあと、付けられなかった語を消しても候補を出さない', async () => {
  counts.mockResolvedValue({ tags: [{ name: '議事録' }] });
  const field = await openField();
  const names = Array.from({ length: 14 }, (_, i) => `t${i}`);
  await type(field, `${names.join(',')},`);
  const full = ['設計', '運用', '手順', ...names.slice(0, 13)];
  expect(added()).toEqual(full);
  expect(field.value).toBe('t13');
  await type(field, '');
  expect(suggested()).toEqual([]);
  // 1 つ外して開き直せば、また出す
  await act(async () =>
    document.querySelector<HTMLElement>('[aria-label="タグ「運用」を外す"]')?.click(),
  );
  await openField();
  expect(suggested()).toEqual(['議事録']);
});

it('タグを付けたことがない人には、候補の欄を出さない', async () => {
  const field = await openField();
  expect(document.querySelector('ul[aria-label="自分がよく付けるタグ"]')).toBeNull();
  await act(async () => field.blur());
  await openField();
  expect(counts).toHaveBeenCalledTimes(1);
});

it('自分のタグを取れなければ候補を出さず、次に欄を開いたときに取り直す', async () => {
  counts.mockRejectedValueOnce(new Error('取れない'));
  const field = await openField();
  expect(suggested()).toEqual([]);
  await act(async () => field.blur());
  counts.mockResolvedValue({ tags: [{ name: '議事録' }] });
  await openField();
  expect(suggested()).toEqual(['議事録']);
});
