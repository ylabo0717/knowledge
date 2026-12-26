// @vitest-environment jsdom

import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages } from '../../i18n/testing';

const list = vi.hoisted(() => vi.fn<() => Promise<{ tags: { name: string }[] }>>());
vi.mock('../../lib/api', () => ({ browserApi: { tags: { list } } }));

import { TagInput } from './tag-input';

function Tags() {
  const [tags, setTags] = useState(['設計', '運用', '手順']);
  return <TagInput tags={tags} onChange={setTags} />;
}

const known = { tags: ['LLM', 'GitHub Copilot', '設計'].map((name) => ({ name })) };

let root: Root;
beforeEach(async () => {
  list.mockReset().mockResolvedValue(known);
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
