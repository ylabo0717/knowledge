// @vitest-environment jsdom
import type { Locale } from 'next-intl';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WithMessages } from '../../i18n/testing';
import { registerPendingSave } from '../../lib/pending-saves';
import { asksBeforeUnload } from '../../lib/testing/asks-before-unload';
import { UnsavedMark } from '../../lib/unsaved-mark';
import { LanguageForm } from './language-form';
import { ProfileForm } from './profile-form';

const refresh = vi.hoisted(() => vi.fn());
const update = vi.hoisted(() => vi.fn());
vi.mock('../../lib/api', async (original) => ({
  ...(await original<object>()),
  browserApi: { me: { update } },
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));
const reload = vi.fn();

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('location', { ...window.location, protocol: 'http:', reload });
  // biome-ignore lint/suspicious/noDocumentCookie: 前のテストが書いた Cookie を消す
  document.cookie = 'knowledge-locale=; Max-Age=0';
});
afterEach(() => {
  sessionStorage.clear();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  document.body.innerHTML = '';
});

const introduction = { affiliation: '', bio: '', interests: [], interestsUpdatedAt: null };

/** screen の言語の設定の画面で English を選ぶ。saved は本人が前に選んだ言語 */
async function chooseEnglish({
  saved = 'ja',
  screen = 'ja',
  draft = false,
  afterwards,
}: {
  draft?: boolean;
  saved?: Locale | null;
  screen?: Locale;
  /** English を選んで応答が返ったあとの操作 */
  afterwards?: (radio: (name: string) => HTMLElement | null | undefined) => Promise<void>;
} = {}) {
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <WithMessages locale={screen}>
        <LanguageForm saved={saved} />
        {draft && <ProfileForm me={{ id: 'u', displayName: '佐藤', introduction }} />}
        <UnsavedMark />
      </WithMessages>,
    ),
  );
  if (draft) {
    const bio = container.querySelector<HTMLInputElement>('input[name=bio]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(bio, 'DB の係');
    await act(async () => bio?.dispatchEvent(new Event('input', { bubbles: true })));
  }
  const radio = (name: string) =>
    [...container.querySelectorAll('label')]
      .find((label) => label.textContent === name)
      ?.querySelector<HTMLElement>('[role=radio]');
  const shown = ['日本語', 'English'].find(
    (name) => radio(name)?.getAttribute('aria-checked') === 'true',
  );
  const text = container.textContent ?? '';
  await act(async () => radio('English')?.click());
  await afterwards?.(radio);
  const result = {
    shown,
    text,
    chosen: radio('English')?.getAttribute('aria-checked') === 'true',
    alert: container.querySelector('[role=alert]')?.textContent ?? null,
  };
  await act(async () => root.unmount());
  return result;
}

describe('設定の表示する言語', () => {
  it('選ぶと保存し、Cookie に写してからページごと読み込み直す', async () => {
    update.mockResolvedValue({ locale: 'en' });
    reload.mockImplementation(() => expect(document.cookie).toContain('knowledge-locale=en'));
    expect(await chooseEnglish()).toMatchObject({ shown: '日本語', chosen: true, alert: null });
    expect(update).toHaveBeenCalledWith({ locale: 'en' });
    expect(reload).toHaveBeenCalledOnce();

    // 読み込み直した画面で 1 度だけ伝える
    reload.mockImplementation(() => {});
    expect((await chooseEnglish({ saved: 'en', screen: 'en' })).text).toContain('Saved');
    expect((await chooseEnglish({ saved: 'en', screen: 'en' })).text).not.toContain('Saved');
  });

  it('まだ選んでいなければ、どれも選ばずにメールの言語を伝え、いまの画面と同じ言語も選べる', async () => {
    update.mockResolvedValue({ locale: 'en' });
    reload.mockImplementation(() => {});
    const { shown, text, chosen } = await chooseEnglish({ saved: null, screen: 'en' });
    expect(shown).toBeUndefined();
    expect(text).toContain('notification emails are in Japanese');
    expect(chosen).toBe(true);
    expect(update).toHaveBeenCalledWith({ locale: 'en' });
    expect(reload).toHaveBeenCalledOnce();
  });

  it('本の編集などに保存していない変更があっても、読み込み直すのを止めない', async () => {
    update.mockResolvedValue({ locale: 'en' });
    const asked = vi.fn();
    reload.mockImplementation(() => asked(asksBeforeUnload()));
    await chooseEnglish();
    expect(asked).toHaveBeenCalledExactlyOnceWith(false);
  });

  it('言語の保存中にリンクでの移動を取り消しても、入力を残したまま表示を更新する', async () => {
    const confirm = vi.fn(() => false);
    vi.stubGlobal('confirm', confirm);
    update.mockImplementationOnce(async () => {
      const link = document.body.appendChild(document.createElement('a'));
      link.href = '/tags';
      link.click();
      return { locale: 'en' };
    });
    await chooseEnglish({ draft: true });
    expect(confirm).toHaveBeenCalledOnce();
    expect(refresh).toHaveBeenCalledOnce();
    expect(reload).not.toHaveBeenCalled();
  });

  it('保存できなければ、元の言語に戻して知らせる', async () => {
    update.mockRejectedValue(new Error('届かない'));
    const { chosen, alert } = await chooseEnglish();
    expect(chosen).toBe(false);
    expect(alert).not.toBeNull();
    expect(document.cookie).not.toContain('knowledge-locale');
    expect(reload).not.toHaveBeenCalled();
  });

  it('保存を待つ間にほかのページへ移っていたら、言語は変えるが、移った先（書いている途中かもしれない）を読み込み直さない', async () => {
    update.mockImplementation(async () => {
      vi.stubGlobal('location', { ...window.location, pathname: '/notes/new' });
      return { locale: 'en' };
    });
    expect(await chooseEnglish()).toMatchObject({ alert: null });
    expect(document.cookie).toContain('knowledge-locale=en');
    expect(reload).not.toHaveBeenCalled();
  });

  it('ほかのページへ移っていた間に変え終えた画面に「戻る」で来たら、元の言語に選び直せる', async () => {
    update.mockImplementationOnce(async () => {
      vi.stubGlobal('location', { ...window.location, pathname: '/notes/new' });
      return { locale: 'en' };
    });
    update.mockResolvedValue({ locale: 'ja' });
    reload.mockImplementation(() => {});
    const { chosen } = await chooseEnglish({
      afterwards: (radio) => act(async () => radio('日本語')?.click()),
    });
    expect(update).toHaveBeenLastCalledWith({ locale: 'ja' });
    expect(chosen).toBe(false);
    expect(reload).toHaveBeenCalledOnce();
  });

  it('書いたノートの保存が済まなければ、言語を変えない', async () => {
    const stop = registerPendingSave(
      async () => false,
      () => null,
    );
    const { chosen, alert } = await chooseEnglish();
    stop();
    expect(chosen).toBe(false);
    expect(alert).toContain('保存できていない変更や添付がある');
    expect(update).not.toHaveBeenCalled();
  });
});
