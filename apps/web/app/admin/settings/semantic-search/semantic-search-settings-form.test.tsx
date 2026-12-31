// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WithMessages } from '../../../../i18n/testing';
import type { ManagedSemanticSearchSettings } from '../../../../lib/api';

const api = vi.hoisted(() => ({ update: vi.fn(), check: vi.fn() }));
vi.mock('../../../../lib/api', () => ({
  browserApi: { admin: { semanticSearchSettings: api } },
}));

import { SemanticSearchSettingsForm } from './semantic-search-settings-form';

let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  api.update.mockReset();
  api.check.mockReset();
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

const values = { url: 'http://tei:8080', model: 'm', revision: 'r', minSimilarity: 0.82 };
const opened: ManagedSemanticSearchSettings = { ...values, managedByEnv: false };

const show = (initial: ManagedSemanticSearchSettings) =>
  act(async () =>
    root.render(
      <WithMessages>
        <SemanticSearchSettingsForm initial={initial} />
      </WithMessages>,
    ),
  );
const type = (name: string, value: string) =>
  act(async () => {
    const field = document.querySelector<HTMLInputElement>(`[name=${name}]`);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, value);
    field?.dispatchEvent(new Event('input', { bubbles: true }));
  });
const save = () => act(async () => document.querySelector('form')?.requestSubmit());
const check = () =>
  act(async () =>
    [...document.querySelectorAll('button')]
      .find((button) => button.textContent === '接続を確認')
      ?.click(),
  );
const alertText = () =>
  [...document.querySelectorAll('[role=alert]')].map((alert) => alert.textContent).join('\n');
const statusText = () => document.querySelector('[role=status]')?.textContent;

describe('SemanticSearchSettingsForm', () => {
  it('打った内容を、開いたときの設定を添えて保存する', async () => {
    api.update.mockResolvedValue({ ...opened, minSimilarity: 0.5 });
    await show(opened);
    await type('minSimilarity', ' 0.5 ');
    await save();
    expect(api.update).toHaveBeenCalledWith({ ...values, minSimilarity: 0.5, base: opened });
    expect(statusText()).toBe('保存しました');
  });

  it('形の合わない欄は、どう直すかを知らせて、保存も確認もしない', async () => {
    await show(opened);
    for (const [name, wrong, message] of [
      ['url', 'tei:8080', 'URL は'],
      ['model', '', 'モデルの名前を'],
      ['revision', ' ', 'リビジョンを'],
      ['minSimilarity', '', '-1 から 1'],
      ['minSimilarity', '1.5', '-1 から 1'],
    ] as const) {
      await type(name, wrong);
      await save();
      expect(alertText()).toContain(message);
      await check();
      expect(alertText()).toContain(message);
      await type(name, String(values[name]));
    }
    expect(api.update).not.toHaveBeenCalled();
    expect(api.check).not.toHaveBeenCalled();
  });

  it('保存せずに、打った内容で確かめる。使えなければ、わけと直し方を出す', async () => {
    api.check.mockResolvedValueOnce({ failure: null });
    await show(opened);
    await type('url', 'http://b:8080');
    await check();
    expect(api.check).toHaveBeenCalledWith({ settings: { ...values, url: 'http://b:8080' } });
    expect(api.update).not.toHaveBeenCalled();
    // 結果が出たあとに欄を書き換えても、どのサーバーとモデルで確かめた結果か分かる
    await type('url', 'http://typo:8080');
    expect(statusText()).toContain(`http://b:8080 でモデル「${values.model}」を使える`);
    await type('url', 'http://b:8080');
    for (const [failure, message] of [
      [{ reason: 'unreachable', actual: null }, 'http://b:8080 に接続できませんでした'],
      [{ reason: 'not_embedding', actual: null }, '埋め込みを作成できません'],
      [{ reason: 'dimensions', actual: null }, '512 次元'],
      [{ reason: 'host_not_allowed', actual: null }, 'http://b:8080 のホストへの送信は'],
      [{ reason: 'model_mismatch', actual: { model: 'other', revision: 'r-2' } }, 'r-2'],
      [{ reason: 'model_mismatch', actual: { model: 'other', revision: null } }, '不明'],
    ] as const) {
      api.check.mockResolvedValueOnce({ failure });
      await check();
      expect(alertText()).toContain(message);
      expect(statusText()).toBeUndefined();
    }
  });

  it('環境変数で決めていれば、値だけを見せ、いまの設定で確かめられる', async () => {
    api.check.mockResolvedValue({ failure: null });
    await show({ ...opened, managedByEnv: true });
    expect(document.querySelector('form')).toBeNull();
    expect(document.body.textContent).toContain('http://tei:8080');
    expect(document.body.textContent).toContain('EMBEDDING_URL');
    await check();
    expect(api.check).toHaveBeenCalledWith({});
    expect(statusText()).toContain('http://tei:8080 で');
  });

  it('応答を待つ間にもう一度押しても、接続の確認も保存も 1 回だけ送る', async () => {
    api.check.mockReturnValue(new Promise(() => {}));
    api.update.mockReturnValue(new Promise(() => {}));
    await show(opened);
    const [checkButton, saveButton] = [
      ...document.querySelectorAll('button[data-agent-confirm]'),
    ] as HTMLElement[];
    for (const button of [checkButton, checkButton, saveButton, saveButton]) {
      await act(async () => button?.click());
    }
    expect(api.check).toHaveBeenCalledTimes(1);
    expect(api.update).toHaveBeenCalledTimes(1);
  });
});
