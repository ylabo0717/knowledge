// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages } from '../../../i18n/testing';

const notes = vi.hoisted(() => ({ taskMarks: vi.fn(), changeTaskMarks: vi.fn() }));
vi.mock('../../../lib/api', () => ({ browserApi: { notes } }));

import { ORPCError } from '@orpc/client';
import { BODY_ID } from '../../../lib/note-sections';
import { openTaskCount, taskKeys } from '../../../lib/task-marks';
import { BodyHtml } from '../../body-html';
import { TaskMarks } from './task-marks';

const box = (checked = '') =>
  `<input type="checkbox"${checked} disabled aria-label="項目" lang="ja">`;
const item = (text: string, rest = '') =>
  `<li class="task-list-item">${box()} ${text}${rest}</li>\n`;
const list = (...items: string[]) => `<ul class="contains-task-list">\n${items.join('')}</ul>`;

/** 保存してある印 */
let server: string[] = [];
let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  server = [];
  notes.taskMarks.mockReset().mockImplementation(async () => ({ keys: [...server] }));
  notes.changeTaskMarks
    .mockReset()
    .mockImplementation(async ({ add, remove }: { add: string[]; remove: string[] }) => {
      server = [...server.filter((key) => !remove.includes(key)), ...add];
      return { keys: [...server] };
    });
  root = createRoot(document.body);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

const show = (html: string) =>
  act(async () =>
    root.render(
      <WithMessages>
        <TaskMarks id="n" html={html} />
        <BodyHtml id={BODY_ID} className="note-body" html={html} />
      </WithMessages>,
    ),
  );
const boxes = () => [...document.querySelectorAll<HTMLInputElement>('.note-body input')];
const bar = () => document.body.textContent ?? '';
const button = (name: string) =>
  [...document.querySelectorAll('button')].find((b) => b.textContent === name);

it('項目の文を名前にして押せるようにし、数を出す。書いた人が済みにした項目は変えさせない', async () => {
  await show(
    list(
      item('鍵を <b>借りる</b>', `\n${list(item('窓口へ行く'))}`),
      `<li class="task-list-item"><p>${box(' checked')} 済み</p></li>`,
      `<li class="task-list-item"><p>${box()} 返す</p><p>閉館まで</p></li>`,
    ),
  );
  expect(bar()).toContain('自分用のチェック0/3');
  expect(boxes().map((b) => [b.getAttribute('aria-label'), b.checked, b.disabled])).toEqual([
    ['鍵を 借りる', false, false],
    ['窓口へ行く', false, false],
    ['項目', true, true],
    ['返す', false, false],
  ]);
  await act(async () => boxes()[1]?.click());
  expect(bar()).toContain('自分用のチェック1/3');
  expect(server).toEqual([taskKeys(['窓口へ行く'])[0]]);
  expect(boxes().map((b) => b.checked)).toEqual([false, true, true, false]);
});

it('開き直すと前に付けたものが付いていて、ほかの文の項目が増えても同じ項目に付く', async () => {
  server = taskKeys(['掃除', '掃除']).slice(1);
  await show(list(item('掃除'), item('掃除')));
  expect(boxes().map((b) => b.checked)).toEqual([false, true]);
  await show(list(item('換気'), item('掃除'), item('掃除')));
  expect(boxes().map((b) => b.checked)).toEqual([false, false, true]);
  expect(bar()).toContain('1/3');
  expect(bar()).not.toContain('チェックが外れました');
});

it('文が変わった項目は未完了に戻して知らせ、閉じたらその印を消す', async () => {
  const keys = taskKeys(['鍵を借りる', '返す']);
  server = [...keys];
  await show(list(item('鍵を 2 本借りる'), item('返す')));
  expect(boxes().map((b) => b.checked)).toEqual([false, true]);
  expect(bar()).toContain('ノートの更新で、1 件のチェックが外れました。');
  await act(async () => button('閉じる')?.click());
  expect(bar()).not.toContain('チェックが外れました');
  expect(server).toEqual(keys.slice(1));
});

it('読み込めなければ押せないままにして読み直せる。保存できなければ、残っている状態に戻して知らせる', async () => {
  notes.taskMarks.mockRejectedValueOnce(new TypeError('通信断'));
  await show(list(item('掃除')));
  expect(boxes()[0]?.disabled).toBe(true);
  expect(document.querySelector('[role="alert"]')?.textContent).toContain('読み込めませんでした');
  await act(async () => button('再読み込み')?.click());
  expect(boxes()[0]?.disabled).toBe(false);
  expect(document.querySelector('[role="alert"]')).toBeNull();
  notes.changeTaskMarks.mockRejectedValueOnce(new TypeError('通信断'));
  await act(async () => boxes()[0]?.click());
  expect(boxes()[0]?.checked).toBe(false);
  expect(document.querySelector('[role="alert"]')?.textContent).toContain('保存できませんでした');
});

it('脚注の番号や、画面が足した文言が変わっても、同じ項目とみなす', async () => {
  const text = (number: number, note: string) =>
    `鍵を返す<sup><a data-footnote-ref>${number}</a></sup><span class="external-image-note">${note}</span>`;
  await show(list(item(text(1, '外部の画像'))));
  await act(async () => boxes()[0]?.click());
  await show(list(item(text(2, 'External image'))));
  expect(boxes()[0]?.checked).toBe(true);
  expect(boxes()[0]?.getAttribute('aria-label')).toBe('鍵を返す');
});

it('読めなくなったノートとログイン切れでは、そのわけを出す', async () => {
  await show(list(item('掃除')));
  const expired = new ORPCError('UNAUTHORIZED', { defined: true });
  notes.changeTaskMarks.mockRejectedValueOnce(expired);
  notes.taskMarks.mockRejectedValueOnce(expired);
  await act(async () => boxes()[0]?.click());
  const alert = document.querySelector('[role="alert"]');
  expect(alert?.querySelector('a')?.getAttribute('href')).toBe('/login');
  expect(alert?.textContent).not.toContain('保存できませんでした');
});

it('書いた人が済みにした項目は、付けられる項目に数えない', () => {
  expect(openTaskCount(list(item('掃除'), item('換気')) + box(' checked'))).toBe(2);
  expect(openTaskCount('<p>本文</p>')).toBe(0);
});
