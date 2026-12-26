// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WithMessages } from '../../../../i18n/testing';

const update = vi.hoisted(() => vi.fn());
const read = vi.hoisted(() => vi.fn());
vi.mock('../../../../lib/api', () => ({
  browserApi: { announcement: read, admin: { announcement: { update } } },
}));

import { AnnouncementForm } from './announcement-form';

let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  update.mockReset();
  read.mockReset().mockResolvedValue({ announcement: null });
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});
const show = (message: string) =>
  act(async () =>
    root.render(
      <WithMessages>
        <AnnouncementForm initial={{ message }} />
      </WithMessages>,
    ),
  );
const type = (value: string) =>
  act(async () => {
    const field = document.querySelector('textarea');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
      field,
      value,
    );
    field?.dispatchEvent(new Event('input', { bubbles: true }));
  });
const save = () => act(async () => document.querySelector('form')?.requestSubmit());

describe('AnnouncementForm', () => {
  it('改行をそのまま送り、保存できたら画面の隅のお知らせも読み直す', async () => {
    update.mockResolvedValueOnce({ message: '一行目\n二行目' });
    await show('');
    await type('一行目\n二行目 ');
    await save();
    expect(update).toHaveBeenCalledWith({ message: '一行目\n二行目', base: { message: '' } });
    expect(document.body.textContent).toContain('保存しました');
    expect(read).toHaveBeenCalledOnce();
  });

  it('長すぎる文は、上限を知らせて送らない', async () => {
    await show('');
    await type('あ'.repeat(501));
    await save();
    expect(update).not.toHaveBeenCalled();
    expect(document.querySelector('[role=alert]')?.textContent).toBe(
      'お知らせは 500 文字以内で入力してください。',
    );
  });
});
