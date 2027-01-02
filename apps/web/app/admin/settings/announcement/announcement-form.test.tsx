// @vitest-environment jsdom

import { announcementSettingsInput, timeZones } from '@knowledge/contract';
import { ORPCError } from '@orpc/client';
import { Activity, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WithMessages, wordsIn } from '../../../../i18n/testing';

const router = vi.hoisted(() => ({ bfcacheId: 'first' }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));
const update = vi.hoisted(() => vi.fn());
const read = vi.hoisted(() => vi.fn());
vi.mock('../../../../lib/api', () => ({
  browserApi: { announcement: read, admin: { announcement: { update } } },
}));

import { localTime } from '../../../../lib/site-time';
import { asksBeforeUnload } from '../../../../lib/testing/asks-before-unload';
import { SettingsDraft } from '../settings-draft';
import { AnnouncementForm } from './announcement-form';

let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  router.bfcacheId = 'first';
  update.mockReset();
  read.mockReset().mockResolvedValue({ announcement: null });
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const show = (message: string, expiresAt?: string, userId = 'alice', visible = true) =>
  act(async () =>
    root.render(
      <WithMessages>
        <Activity mode={visible ? 'visible' : 'hidden'}>
          <SettingsDraft key={userId}>
            <AnnouncementForm initial={{ message, expiresAt }} />
          </SettingsDraft>
        </Activity>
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

const changeEnd = (value: string) =>
  act(async () => {
    const field = document.querySelector('input[name="expiresAt"]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, value);
    field?.dispatchEvent(new Event('input', { bubbles: true }));
  });

const values = () => [
  document.querySelector('textarea')?.value,
  document.querySelector<HTMLInputElement>('input[name="expiresAt"]')?.value,
];
describe('AnnouncementForm', () => {
  it('終了日時は、全体設定の時間帯の時計で見せ、その時刻として送る', async () => {
    const initial = { message: '点検', expiresAt: '2031-07-01T22:00:00.000Z' };
    await act(async () =>
      root.render(
        <WithMessages timeZone="America/New_York">
          <SettingsDraft>
            <AnnouncementForm initial={initial} />
          </SettingsDraft>
        </WithMessages>,
      ),
    );
    expect(document.body.textContent).toContain('終了日時（任意・米国東部時間）');
    expect(values()).toEqual(['点検', '2031-07-01T18:00']);
    await changeEnd('2031-12-25T18:30');
    update.mockResolvedValueOnce({ message: '点検', expiresAt: '2031-12-25T23:30:00.000Z' });
    await save();
    expect(update).toHaveBeenCalledWith({
      message: '点検',
      expiresAt: '2031-12-25T23:30:00.000Z',
      base: initial,
    });
  });

  it('受け付けるいちばん遅い終了日時は、どの時間帯に変えても欄に入る', () => {
    const accepts = (expiresAt: string) =>
      announcementSettingsInput.safeParse({ message: '点検', expiresAt }).success;
    expect(accepts('9999-12-31T09:59:00Z')).toBe(true);
    expect(accepts('9999-12-31T10:00:00Z')).toBe(false);
    const latest = new Date('9999-12-31T09:59:00Z');
    expect(timeZones().filter((zone) => localTime(latest, zone) > '9999-12-31T23:59')).toEqual([]);
    expect(timeZones().filter((zone) => localTime(latest, zone).length !== 16)).toEqual([]);
  });

  it.each(['0202-01-02T09:00', '9999-12-31T23:59'])(
    '受け付けない終了日時（%s）なら、送らずにわけを出す',
    async (end) => {
      await act(async () =>
        root.render(
          <WithMessages timeZone="America/New_York">
            <AnnouncementForm initial={{ message: '点検' }} />
          </WithMessages>,
        ),
      );
      await changeEnd(end);
      await save();
      expect(document.querySelector('[role="alert"]')?.textContent).toBe(
        wordsIn('AnnouncementForm')('invalidEnd'),
      );
      expect(update).not.toHaveBeenCalled();
    },
  );

  it('履歴で戻ってからリンクで開き直しても書きかけと比較元を残し、保存した後は最新の設定を読む', async () => {
    await show('最初');
    await type('編集中');
    await changeEnd('2031-12-25T18:30');
    await show('最初', undefined, 'alice', false);
    router.bfcacheId = 'second';
    await show('ほかの画面で変更');
    expect(values()).toEqual(['編集中', '2031-12-25T18:30']);
    expect(update).not.toHaveBeenCalled();
    update.mockResolvedValueOnce({ message: '編集中', expiresAt: '2031-12-25T09:30:00.000Z' });
    await save();
    expect(update).toHaveBeenCalledWith({
      message: '編集中',
      expiresAt: '2031-12-25T09:30:00.000Z',
      base: { message: '最初', expiresAt: undefined },
    });
    expect(asksBeforeUnload()).toBe(false);
    router.bfcacheId = 'third';
    await show('別の設定');
    expect(values()).toEqual(['別の設定', '']);
  });
  it('終了日時だけを入力したときも、ほかの画面の変更で元の文を書き換えない', async () => {
    await show('最初');
    await changeEnd('2031-12-25T18:30');
    await show('最初', undefined, 'alice', false);
    router.bfcacheId = 'second';
    await show('別の文');
    expect(values()).toEqual(['最初', '2031-12-25T18:30']);
  });
  it('別の利用者になってから元の利用者で開き直しても前の文と期限を見せない', async () => {
    await show('最初');
    await type('編集中');
    await changeEnd('2031-12-25T18:30');
    for (const userId of ['bob', 'alice']) {
      await show('現在の文', undefined, userId);
      expect(values()).toEqual(['現在の文', '']);
      expect(asksBeforeUnload()).toBe(false);
    }
    expect(update).not.toHaveBeenCalled();
  });
  it('移動の確認で破棄を選んだら戻っても書きかけを見せない', async () => {
    vi.stubGlobal(
      'confirm',
      vi.fn(() => true),
    );
    await show('最初');
    await type('編集中');
    await changeEnd('2031-12-25T18:30');
    const link = document.body.appendChild(document.createElement('a'));
    link.href = '/admin/settings/about';
    link.onclick = (event) => event.preventDefault();
    await act(async () => link.click());
    expect(values()).toEqual(['最初', '']);
    expect(asksBeforeUnload()).toBe(false);
    expect(update).not.toHaveBeenCalled();
  });

  it('日本時間で終了日時だけを変更して保存し、期限を外すこともできる', async () => {
    const message = '休止';
    const first = { message, expiresAt: '2031-01-01T15:00:00.000Z' };
    const later = { message, expiresAt: '2031-01-01T15:30:00.000Z' };
    await show(message, first.expiresAt);
    expect(document.querySelector<HTMLInputElement>('input[name="expiresAt"]')?.value).toBe(
      '2031-01-02T00:00',
    );
    await changeEnd('2031-01-02T00:30');
    expect(asksBeforeUnload()).toBe(true);
    update.mockResolvedValueOnce(later);
    await save();
    expect(document.querySelector('[role=alert]')?.textContent).toBeUndefined();
    expect(document.querySelector('form')?.checkValidity()).toBe(true);
    expect(update).toHaveBeenCalledWith({ ...later, base: first });
    expect(asksBeforeUnload()).toBe(false);
    await changeEnd('');
    update.mockResolvedValueOnce({ message });
    await save();
    expect(update).toHaveBeenLastCalledWith({ message, base: later });
    expect(asksBeforeUnload()).toBe(false);
  });

  it('ほかの画面で期限を外したら、競合後は終了の案内を消し、入力中の文は残す', async () => {
    vi.setSystemTime(new Date('2026-12-25T01:00:00Z'));
    await show('予定', '2026-12-25T00:00:00.000Z');
    expect(document.body.textContent).toContain('表示は終了しました');
    await type('変更中');
    update.mockRejectedValueOnce(
      new ORPCError('CONFLICT', {
        defined: true,
        status: 409,
        data: { current: { message: '予定' } },
      }),
    );
    await save();
    expect(document.querySelector('dl')?.textContent).toContain('予定');
    expect(document.body.textContent).not.toContain('表示は終了しました');
    expect(document.querySelector('textarea')?.value).toBe('変更中');
    expect(asksBeforeUnload()).toBe(true);
  });

  it('終了済みの文を残し、文を空にして取り下げると終了日時も消す', async () => {
    vi.setSystemTime(new Date('2026-12-25T01:00:00Z'));
    await show('予定', '2020-03-01T00:00:00.000Z');
    expect(document.body.textContent).toContain('表示は終了しました');
    await type('');
    update.mockResolvedValueOnce({ message: '' });
    await save();
    expect(document.querySelector<HTMLInputElement>('input[name="expiresAt"]')?.value).toBe('');
    expect(asksBeforeUnload()).toBe(false);
  });

  it('未保存の文を残して設定の切り替えを取り消せる。保存中に続きを書いた場合も保護する', async () => {
    const confirm = vi.fn(() => false);
    vi.stubGlobal('confirm', confirm);
    const link = document.body.appendChild(document.createElement('a'));
    link.href = '/admin/settings/about';
    const move = () =>
      link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    await show('今夜停止します');
    expect(asksBeforeUnload()).toBe(false);
    await type('延期します');
    expect(move()).toBe(false);
    expect(confirm).toHaveBeenCalledWith(
      'お知らせに未保存の変更があります。保存せずに移動しますか？',
    );
    expect(document.querySelector('textarea')?.value).toBe('延期します');
    expect(update).not.toHaveBeenCalled();
    let reply = () => {};
    update.mockReturnValueOnce(
      new Promise((resolve) => {
        reply = () => resolve({ message: '延期します' });
      }),
    );
    await save();
    await type('延期します。次回は明日です');
    await act(async () => reply());
    expect(move()).toBe(false);
    expect(asksBeforeUnload()).toBe(true);
    await type('延期します');
    expect(asksBeforeUnload()).toBe(false);
  });

  it('改行をそのまま送り、保存できたら画面の隅のお知らせも読み直す', async () => {
    update.mockResolvedValueOnce({ message: '一行目\n二行目' });
    await show('');
    await type('一行目\n二行目 ');
    await save();
    expect(update).toHaveBeenCalledWith({ message: '一行目\n二行目', base: { message: '' } });
    expect(document.body.textContent).toContain('保存しました');
    expect(read).toHaveBeenCalledOnce();
    expect(asksBeforeUnload()).toBe(false);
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
