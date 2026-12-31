// @vitest-environment jsdom

import { ORPCError } from '@orpc/client';
import { act, type ComponentProps, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages } from '../../../i18n/testing';

vi.mock('next/navigation', () => ({ useRouter: () => ({}) }));
const api = vi.hoisted(() => ({
  picked: [] as string[],
  sent: [] as string[][],
  conflict: false,
  bases: [] as string[][],
  lost: false,
}));
vi.mock('../../../lib/api', () => ({
  browserApi: {
    users: {
      get: async () => ({
        pickedNotes: api.picked.map((id, i) => ({ id, title: id, number: i + 1 })),
      }),
    },
    me: {
      pickNotes: async ({ noteIds, baseNoteIds }: { noteIds: string[]; baseNoteIds: string[] }) => {
        api.bases.push(baseNoteIds);
        if (api.conflict) throw new ORPCError('CONFLICT', { defined: true, status: 409 });
        if (api.lost) throw new TypeError('Failed to fetch');
        api.sent.push(noteIds);
        api.picked = noteIds;
        return { pickedNotes: noteIds.map((id) => ({ id })) };
      },
    },
  },
}));

import { PickNoteButton } from './pick-note-button';

const settled = vi.fn();
let root: Root;
/** 確定した状態を持つ、親（PublishedActions）の代わり */
function Shown(props: Omit<ComponentProps<typeof PickNoteButton>, 'onChange'>) {
  const [now, setNow] = useState(props.picked);
  const change = (next: boolean) => {
    settled(next);
    setNow(next);
  };
  return <PickNoteButton {...props} picked={now} onChange={change} />;
}
const button = () => document.querySelector('button');
const description = () =>
  document.getElementById(button()?.getAttribute('aria-describedby') ?? '')?.textContent;
const press = () => act(async () => button()?.click());
const show = (initial: boolean) =>
  act(async () =>
    root.render(
      <WithMessages>
        <Shown id="n-1" handle="sato" picked={initial} />
      </WithMessages>,
    ),
  );

beforeEach(() => {
  settled.mockReset();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  Object.assign(api, { picked: [], sent: [], lost: false, conflict: false, bases: [] });
  root = createRoot(document.body);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

it('押すと、ほかの画面で選んだものも残して最後に足し、もう一度押すと外す', async () => {
  await show(false);
  api.picked = ['n-2'];
  await press();
  expect(button()?.getAttribute('aria-pressed')).toBe('true');
  expect(settled).toHaveBeenCalledTimes(1);
  await press();
  expect(button()?.getAttribute('aria-pressed')).toBe('false');
  expect(api.sent).toEqual([['n-2', 'n-1'], ['n-2']]);
  // 前に開いた自分のページにも出るよう、変えるたびに知らせる
  expect(settled).toHaveBeenCalledTimes(2);
});

it.each([false, true])(
  '何が起きるボタンかを、ツールチップと読み上げで伝える（picked: %s）',
  async (picked) => {
    await show(picked);
    // 「自分のページ」のリンクの名前は、ボタンの説明に混ぜない
    expect(description()).toBe('読者向けに自分のページに表示（3 件まで）');
  },
);

it('ほかの画面で追加済みなら、もう一度送って並べ替えない', async () => {
  await show(false);
  api.picked = ['n-1', 'n-2'];
  await press();
  expect(api.sent).toEqual([]);
  expect(button()?.getAttribute('aria-pressed')).toBe('true');
});

it('ほかの画面で外してあれば、もう一度送らずに外れたことを表示する', async () => {
  await show(true);
  api.picked = [];
  await press();
  expect(api.sent).toEqual([]);
  expect(button()?.getAttribute('aria-pressed')).toBe('false');
});

it('読み直したあとに並びが変われば、確認した順に送っても変更済みにしない', async () => {
  await show(false);
  api.picked = ['n-3', 'n-2'];
  api.conflict = true;
  await press();
  expect(api.bases).toEqual([['n-3', 'n-2']]);
  expect(button()?.getAttribute('aria-pressed')).toBe('false');
  expect(document.querySelector('[role=alert]')?.textContent).toContain('別の画面');
  api.conflict = false;
  api.picked = ['n-2'];
  await press();
  expect(api.bases[1]).toEqual(['n-2']);
  expect(button()?.getAttribute('aria-pressed')).toBe('true');
});

it('3件を照合して取り消すか、選んだ1件だけを入れ替える', async () => {
  await show(false);
  api.picked = ['n-2', 'n-3', 'n-4'];
  await press();
  expect(document.querySelectorAll('fieldset [aria-pressed]')).toHaveLength(3);
  await act(async () =>
    document.querySelector<HTMLButtonElement>('fieldset > div > button:last-child')?.click(),
  );
  expect(document.querySelector('fieldset')).toBeNull();
  expect(api.sent).toEqual([]);
  await press();
  await act(async () =>
    document.querySelectorAll<HTMLButtonElement>('fieldset [aria-pressed]')[1]?.click(),
  );
  await act(async () =>
    document.querySelector<HTMLButtonElement>('fieldset > div > button')?.click(),
  );
  expect(api.sent).toEqual([['n-2', 'n-1', 'n-4']]);
});

it.each([
  { picked: false, message: '選べませんでした' },
  { picked: true, message: '外せませんでした' },
])(
  '届かなければ、押した操作（picked: $picked）ができなかったことを伝える',
  async ({ picked, message }) => {
    api.lost = true;
    if (picked) api.picked = ['n-1'];
    await show(picked);
    await press();
    expect(document.querySelector('[role=alert]')?.textContent).toContain(message);
    expect(button()?.getAttribute('aria-pressed')).toBe(String(picked));
  },
);

it('入れ替えの応答を失っても、保存済みなら送り直さず選択中に戻す', async () => {
  await show(false);
  api.picked = ['a', 'b', 'c'];
  await press();
  await act(async () =>
    document.querySelectorAll<HTMLButtonElement>('fieldset [aria-pressed]')[1]?.click(),
  );
  const replace = document.querySelector<HTMLButtonElement>('fieldset > div > button');
  api.lost = true;
  await act(async () => replace?.click());
  api.picked = ['a', 'n-1', 'c'];
  api.lost = false;
  await act(async () => {
    replace?.focus();
    replace?.click();
  });
  expect(api.sent).toEqual([]);
  expect(button()?.getAttribute('aria-pressed')).toBe('true');
  expect(document.activeElement).toBe(button());
  expect(document.querySelector('[role=alert]')).toBeNull();
});
