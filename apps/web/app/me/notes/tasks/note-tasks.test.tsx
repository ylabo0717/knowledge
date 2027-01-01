// @vitest-environment jsdom

import { ORPCError } from '@orpc/client';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages } from '../../../../i18n/testing';

const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));
const api = vi.hoisted(() => ({ getDraft: vi.fn(), update: vi.fn() }));
vi.mock('../../../../lib/api', () => ({ browserApi: { notes: api } }));

import { takeWrites, watchLateWrites } from '../../../../lib/own-writes';
import { CORNER_ALERTS } from '../../../corner-alert';
import { NoteTasks } from './note-tasks';

const body = '- [ ] 掃除\n- [ ] 買い物';
let server = { version: 3, markdown: body };
let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  refresh.mockReset();
  server = { version: 3, markdown: body };
  api.getDraft.mockReset().mockImplementation(async () => server);
  api.update.mockReset().mockImplementation(async ({ headers, body: { markdown } }) => {
    if (headers['if-match'] !== `"${server.version}"`) {
      throw new ORPCError('CONFLICT', { defined: true, status: 409 });
    }
    server = { version: server.version + 1, markdown };
    return server;
  });
  document.body.innerHTML = `<div id="app"></div><div id="${CORNER_ALERTS}"></div>`;
  root = createRoot(document.getElementById('app') as HTMLElement);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

const show = (version: number | null = 3, published = true, moreTasks = false) =>
  act(async () =>
    root.render(
      <WithMessages>
        <NoteTasks
          id="n-1"
          version={version}
          published={published}
          tasks={[
            { text: '掃除', line: 1 },
            { text: '買い物', line: 2 },
          ]}
          moreTasks={moreTasks}
          path="/me/notes/n-1"
        />
      </WithMessages>,
    ),
  );
const box = (text: string) =>
  [...document.querySelectorAll<HTMLElement>('[role="checkbox"]')].find((el) =>
    el.closest('label')?.textContent?.includes(text),
  ) as HTMLElement;
const checked = (text: string) => box(text).getAttribute('aria-checked');
const press = (text: string) => act(async () => box(text).click());
const text = () => document.getElementById('app')?.textContent;
const alertText = () => document.querySelector('[role="alert"]')?.textContent;

it('チェックを付けるとその行だけを完了にし、外すと元に戻す。公開しているノートでは、まだ見えないことを伝える', async () => {
  await show();
  expect(text()).toContain('未完了 2 件');
  await press('掃除');
  expect(server.markdown).toBe('- [x] 掃除\n- [ ] 買い物');
  expect(checked('掃除')).toBe('true');
  expect(text()).toContain('未完了 1 件');
  expect(text()).toContain('まだほかの人には見えません');
  // 残りのタスクを開くリンクは、いまのバージョン番号にそろえる
  expect(document.querySelector('a[href="/me/notes/n-1#task-4-2"]')).not.toBeNull();
  await press('掃除');
  expect(server.markdown).toBe(body);
  expect(text()).not.toContain('まだほかの人には見えません');
  expect(refresh).not.toHaveBeenCalled();
});

it('ほかの人が読めないノートでは、公開の案内を出さない', async () => {
  await show(3, false);
  await press('掃除');
  expect(checked('掃除')).toBe('true');
  expect(text()).not.toContain('まだほかの人には見えません');
});

it('一覧を開いたあとに本文が変わっていたら、何も書かずに一覧を読み直す', async () => {
  await show();
  server = { version: 4, markdown: `- [ ] 先にやること\n${body}` };
  await press('掃除');
  expect(api.update).not.toHaveBeenCalled();
  expect(checked('掃除')).toBe('false');
  expect(alertText()).toContain('ノートの内容が変わっていた');
  expect(refresh).toHaveBeenCalledOnce();
  // 読み直した一覧に替わっても、わけは残る
  await show(4);
  expect(alertText()).toContain('ノートの内容が変わっていた');

  // 読んでから書くまでの間に変わったときも同じ
  server = { version: 4, markdown: body };
  api.getDraft.mockImplementationOnce(async () => {
    const read = server;
    server = { version: 5, markdown: `先頭\n${body}` };
    return read;
  });
  await press('掃除');
  expect(server.markdown).toBe(`先頭\n${body}`);
  expect(alertText()).toContain('ノートの内容が変わっていた');
  expect(refresh).toHaveBeenCalledTimes(2);
});

it('保存できなければチェックを戻し、わけを伝える。ほかの人が編集しているときは、それを伝える', async () => {
  await show();
  api.update.mockRejectedValueOnce(new TypeError('通信断'));
  await press('掃除');
  expect(checked('掃除')).toBe('false');
  expect(alertText()).toContain('通信状況を確認');
  api.update.mockRejectedValueOnce(
    new ORPCError('NOTE_BEING_EDITED', { defined: true, status: 409 }),
  );
  await press('買い物');
  expect(checked('買い物')).toBe('false');
  expect(alertText()).toContain('ほかの人が編集しています');
  // はっきり断られたら、保存できたかを疑わない
  const gone = new ORPCError('NOT_FOUND', { defined: true, status: 404 });
  api.update.mockRejectedValueOnce(gone);
  api.getDraft.mockImplementationOnce(async () => server).mockRejectedValueOnce(gone);
  await press('買い物');
  expect(alertText()).not.toContain('確認できませんでした');
  expect(checked('買い物')).toBe('false');
  expect(refresh).not.toHaveBeenCalled();
});

it('保存できたのに応答だけが届かなければ、読んで確かめて完了のままにする。確かめられなければ、そう伝える', async () => {
  const save = api.update.getMockImplementation() as (input: unknown) => Promise<unknown>;
  const loseAnswer = async (input: unknown) => {
    await save(input);
    throw new TypeError('通信断');
  };
  await show();
  takeWrites();
  api.update.mockImplementationOnce(loseAnswer);
  await press('掃除');
  expect(checked('掃除')).toBe('true');
  expect(alertText()).toBeUndefined();
  // 「戻る」で開く前の画面も読み直す
  expect(takeWrites()).toBe(true);
  api.update.mockImplementationOnce(loseAnswer);
  api.getDraft.mockRejectedValueOnce(new TypeError('通信断'));
  await press('買い物');
  expect(alertText()).toContain('変更できたかを確認できませんでした');
});

it('保存の応答が届かず、確かめる前にほかで本文が変わったら、完了にしていないとは言わず、一覧を読み直す', async () => {
  const save = api.update.getMockImplementation() as (input: unknown) => Promise<unknown>;
  await show();
  api.update.mockImplementationOnce(async (input: unknown) => {
    await save(input);
    server = { version: server.version + 1, markdown: `先頭\n${server.markdown}` };
    throw new TypeError('通信断');
  });
  await press('掃除');
  expect(alertText()).toContain('変更できたかを確認できませんでした');
  expect(refresh).toHaveBeenCalledOnce();
});

it('完了にしたら、「戻る」で開く前の画面を読み直せるよう覚えておく。この一覧は読み直さない', async () => {
  takeWrites();
  const late = vi.fn();
  const stop = watchLateWrites(late);
  await show();
  expect(takeWrites()).toBe(false);
  await press('掃除');
  expect(late).not.toHaveBeenCalled();
  expect(takeWrites()).toBe(true);
  stop();
});

it('上限を超えるノートでは、完了にしても、表示している件数を変えない', async () => {
  await show(3, true, true);
  await press('掃除');
  expect(text()).toContain('先頭の 2 件を表示');
});

it('読むだけのノートでは、チェックボックスを出さない', async () => {
  await show(null);
  expect(document.querySelector('[role="checkbox"]')).toBeNull();
  expect(document.querySelectorAll('li a[href="/me/notes/n-1"]')).toHaveLength(2);
});
