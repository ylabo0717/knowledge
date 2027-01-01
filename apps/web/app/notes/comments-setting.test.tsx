// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WithMessages } from '../../i18n/testing';

const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));
vi.mock('../usage-recorders', () => ({ PublishCheckUsage: () => null }));
const changeAcceptsComments = vi.hoisted(() => vi.fn());
vi.mock('../../lib/api', () => ({ browserApi: { notes: { changeAcceptsComments } } }));

import { type AutosaveState, initialAutosave, newAutosave, transition } from '../../lib/autosave';
import { CommentsControl } from './comments-setting';
import { PublishControl } from './publish-dialog';

let root: Root;
const toggleSwitch = () => document.querySelector('[role=switch]');
const checked = () => toggleSwitch()?.getAttribute('aria-checked');
const toggle = () =>
  act(async () => toggleSwitch()?.dispatchEvent(new MouseEvent('click', bubbling)));
/** 隠してある、読める人の欄の空の知らせは除く */
const alertText = () =>
  [...document.querySelectorAll('[role=alert]')].find((alert) => !alert.closest('[hidden]'))
    ?.textContent;
const bubbling = { bubbles: true, cancelable: true };

/** 送った要求を、テストが答えるまで待たせる */
function holdAnswer() {
  let answer = { resolve: (_: { acceptsComments: boolean }) => {}, reject: (_: Error) => {} };
  changeAcceptsComments.mockImplementationOnce(
    () =>
      new Promise((resolve, reject) => {
        answer = { resolve, reject };
      }),
  );
  return {
    succeed: (acceptsComments: boolean) => act(async () => answer.resolve({ acceptsComments })),
    fail: () => act(async () => answer.reject(new TypeError('Failed to fetch'))),
  };
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  changeAcceptsComments.mockReset();
  changeAcceptsComments.mockImplementation(async ({ acceptsComments }) => ({ acceptsComments }));
  refresh.mockReset();
  const container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

describe('読む画面の「コメントと修正提案を受け付ける」', () => {
  const show = (id: string, acceptsComments: boolean) =>
    act(async () =>
      root.render(
        <WithMessages>
          <CommentsControl id={id} acceptsComments={acceptsComments} />
        </WithMessages>,
      ),
    );

  it('切り替えるとすぐに送り、応答の値を出して、画面を読み直す。もう一度切り替えると戻る', async () => {
    await show('n-1', true);
    expect(toggleSwitch()?.closest('label')?.textContent).toBe('コメントと修正提案を受け付ける');
    await toggle();
    expect(checked()).toBe('false');
    expect(refresh).toHaveBeenCalledTimes(1);
    await toggle();
    expect(checked()).toBe('true');
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(changeAcceptsComments.mock.calls).toEqual([
      [{ id: 'n-1', acceptsComments: false }],
      [{ id: 'n-1', acceptsComments: true }],
    ]);
  });

  it('ほかの人のコメントに影響するので、画面のエージェントには人の確認を求める', async () => {
    await show('n-1', true);
    expect(
      toggleSwitch()?.closest('[data-agent-confirm]')?.getAttribute('data-agent-confirm'),
    ).toBe('このノートでコメントと読者からの修正提案を受け付けるかどうかを切り替える');
  });

  it('送っている間は、選んだ値を出したまま、次の切り替えを送らない。フォーカスは残す', async () => {
    await show('n-1', true);
    const answer = holdAnswer();
    (toggleSwitch() as HTMLElement).focus();
    await toggle();
    await toggle();
    expect(checked()).toBe('false');
    expect(document.activeElement).toBe(toggleSwitch());
    expect(changeAcceptsComments).toHaveBeenCalledTimes(1);
    await answer.succeed(false);
    expect(checked()).toBe('false');
  });

  it('送れなければ、切り替える前に戻して、できなかったことを知らせる。次の切り替えで知らせは消える', async () => {
    await show('n-1', true);
    changeAcceptsComments.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await toggle();
    expect(checked()).toBe('true');
    expect(alertText()).toContain('変更できませんでした');
    expect(refresh).not.toHaveBeenCalled();
    await toggle();
    expect(checked()).toBe('false');
    expect(alertText()).toBeUndefined();
  });

  it('ほかのノートに替わると、そのノートのサーバーの値を出す', async () => {
    await show('n-1', true);
    await toggle();
    await show('n-2', true);
    expect(checked()).toBe('true');
  });
});

describe('公開の確認の「コメントと修正提案を受け付ける」', () => {
  const content = { title: '題', tags: [], emoji: null, aiGenerated: false, markdown: '本文' };
  /** 最後の操作のあとの状態 */
  let next: AutosaveState;
  /** まだ公開していないノートの書く画面の状態。acceptsComments はサーバーの応答の値 */
  const unpublished = (over: { id?: string; acceptsComments?: boolean } = {}) =>
    initialAutosave({
      trashScope: 'a'.repeat(64),
      createdByType: 'human',
      id: 'n-1',
      version: 1,
      visibility: 'private',
      publishedRevision: null,
      readers: [],
      coEditors: [],
      hasUnpublishedChanges: true,
      hasUnpublishedAgentEdits: false,
      relationIds: [],
      relationsChanged: false,
      acceptsComments: true,
      secrets: { findings: [], complete: true },
      updatedAt: '2026-12-23T10:00:00+09:00',
      ...content,
      ...over,
    });
  const renderPreview = async () => ({
    kind: 'shown' as const,
    value: { html: '<p>本文</p>', converted: '<p>本文</p>', mentions: [] },
  });
  /** state を出す。押した操作で状態を進めるが、保存や公開の要求には答えない */
  const show = (state: AutosaveState) =>
    act(async () =>
      root.render(
        <WithMessages>
          <PublishControl
            state={state}
            attachments={{ uploading: 0, failed: 0 }}
            onShowFailed={() => {}}
            onDescribe={() => null}
            fire={(event) => {
              next = transition(state, event).state;
            }}
            renderPreview={renderPreview}
            coEditing={false}
          />
        </WithMessages>,
      ),
    );
  const button = (name: string) =>
    [...document.querySelectorAll('button')].find((b) => b.textContent === name);
  const press = (name: string) => act(async () => button(name)?.click());
  const disabled = (element: Element | null | undefined) =>
    element?.getAttribute('aria-disabled') === 'true' || element?.hasAttribute('disabled');
  const confirmName = '非公開で確定';

  it('設定を送っている間は、公開を確定できない。送り終えると確定できる', async () => {
    await show(unpublished());
    await press('公開設定へ');
    expect(checked()).toBe('true');
    expect(disabled(button(confirmName))).toBe(false);
    const answer = holdAnswer();
    await toggle();
    expect(disabled(button(confirmName))).toBe(true);
    await answer.succeed(false);
    expect(changeAcceptsComments).toHaveBeenCalledWith({ id: 'n-1', acceptsComments: false });
    expect(checked()).toBe('false');
    expect(disabled(button(confirmName))).toBe(false);
  });

  it('送れなければ元の値に戻し、確認の中でわけを知らせる。公開は確定できる', async () => {
    await show(unpublished());
    await press('公開設定へ');
    const answer = holdAnswer();
    await toggle();
    await answer.fail();
    expect(checked()).toBe('true');
    expect(alertText()).toContain('変更できませんでした');
    expect(disabled(button(confirmName))).toBe(false);
  });

  it('選んだ値は、確認を閉じて開き直しても、変える前に出た保存の応答が後から届いても残る', async () => {
    await show(unpublished());
    await press('公開設定へ');
    await toggle();
    await press('キャンセル');
    expect(toggleSwitch()).toBeNull();
    await show(unpublished({ acceptsComments: true }));
    await press('公開設定へ');
    expect(checked()).toBe('false');
  });

  it('ほかのノートに替わると、そのノートのサーバーの値を出す', async () => {
    await show(unpublished());
    await press('公開設定へ');
    await toggle();
    await show(unpublished({ id: 'n-2' }));
    expect(checked()).toBe('true');
  });

  it('ノートを作り終えるまでと、公開を送っている間は切り替えられない', async () => {
    await show({ ...newAutosave('key', '題', []), draft: content });
    await press('公開設定へ');
    expect(disabled(toggleSwitch())).toBe(true);
    await toggle();
    expect(changeAcceptsComments).not.toHaveBeenCalled();

    await show(unpublished());
    expect(disabled(toggleSwitch())).toBe(false);
    await press(confirmName);
    await show(next);
    expect(button('確定中…')).toBeDefined();
    expect(disabled(toggleSwitch())).toBe(true);
  });
});
