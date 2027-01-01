// @vitest-environment jsdom

import { EditorView } from '@codemirror/view';
import { ORPCError } from '@orpc/client';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WithMessages } from '../../../../i18n/testing';

const router = vi.hoisted(() => ({ bfcacheId: 'first', refresh: () => {} }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));

import { SettingsDraft } from '../settings-draft';

const update = vi.hoisted(() => vi.fn());
const preview = vi.hoisted(() => vi.fn(async () => ({ html: '<p>変換した案内</p>' })));
vi.mock('../../../../lib/api', () => ({
  browserApi: { admin: { siteGuide: { update } }, preview },
}));

import { asksBeforeUnload } from '../../../../lib/testing/asks-before-unload';
import { SiteGuideForm } from './site-guide-form';

const defaults = { ja: 'ひな形', en: 'Template' };
const opened = {
  ja: '私たちの決まり',
  en: 'Template',
  startHere: null,
  startHereTitle: null,
};

let root: Root;
const open = (locale: 'ja' | 'en') =>
  act(async () =>
    root.render(
      <WithMessages key={locale} locale={locale}>
        <SettingsDraft>
          <SiteGuideForm
            initial={{ ...opened, defaults }}
            writer={{ userId: 'u-1', editorMode: 'source', fileMaxMib: 100 }}
          />
        </SettingsDraft>
      </WithMessages>,
    ),
  );
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  // jsdom にない。広い画面かどうかは、この欄の並びに関わらない
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  router.bfcacheId = 'first';
  update.mockReset().mockImplementation(async ({ base: _, ...sent }) => ({
    ...sent,
    startHereTitle: sent.startHere && '入社したら読む本',
    defaults,
  }));
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await open('ja');
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

const editor = (label: string) => {
  const element = document.querySelector<HTMLElement>(`.cm-content[aria-label="${label}"]`);
  return element && EditorView.findFromDOM(element);
};
const written = (label: string) => editor(label)?.state.doc.toString();
const write = (label: string, body: string) =>
  act(async () => {
    const view = editor(label);
    view?.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: body } });
  });
const button = (name: string) =>
  [...document.querySelectorAll('button')].find((b) => b.textContent === name);
const press = (name: string) => act(async () => button(name)?.click());
const alertText = () => document.querySelector('[role=alert]')?.textContent;
const selected = (tabs = '編集する言語') =>
  document.querySelector(`[aria-label="${tabs}"] [aria-selected=true]`)?.textContent;

describe('SiteGuideForm', () => {
  it('リンクで開き直したときにも書きかけの案内を残す', async () => {
    await write('日本語の案内', '新しい決まり');
    router.bfcacheId = 'second';
    await open('ja');
    expect(written('日本語の案内')).toBe('新しい決まり');
    expect(update).not.toHaveBeenCalled();
  });

  it('未保存の文面を残したままほかのページへの移動を取り消せる', async () => {
    await write('日本語の案内', '新しい決まり');
    const ask = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const link = document.body.appendChild(document.createElement('a'));
    link.href = '/admin/settings';
    try {
      expect(link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))).toBe(
        false,
      );
    } finally {
      link.remove();
      ask.mockRestore();
    }
  });

  it('プレビューは、保存したときと同じく、だれでも読めるノートだけにリンクする', async () => {
    const tab = [...document.querySelectorAll<HTMLElement>('[role=tab]')].find(
      (el) => el.textContent === 'プレビュー' && el.closest('[hidden]') === null,
    );
    await act(async () => tab?.click());
    expect(preview).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ markdown: opened.ja, publicLinks: true }),
    );
    expect(document.body.textContent).toContain('変換した案内');
  });

  it('欄の外に落とすファイルは、開いている言語の欄が受ける', async () => {
    const drag = async () => {
      const event = new Event('dragover', { cancelable: true });
      Object.assign(event, { dataTransfer: { types: ['Files'] } });
      await act(async () => window.dispatchEvent(event));
      const hints = [...document.querySelectorAll('span')].filter((el) =>
        el.textContent?.startsWith('ここにドロップして添付'),
      );
      await act(async () =>
        window.dispatchEvent(Object.assign(new Event('dragleave'), { relatedTarget: null })),
      );
      return hints.map((el) => el.closest('[hidden]') === null);
    };
    const opened = await drag();
    expect(opened).not.toHaveLength(0);
    expect(opened).not.toContain(false);
    await press('英語');
    const switched = await drag();
    expect(switched).not.toHaveLength(0);
    expect(switched).not.toContain(false);
  });

  it('画面の言語の案内から開く', async () => {
    expect(selected()).toBe('日本語');
    await open('en');
    expect(selected('Language to edit')).toBe('English');
  });

  it('日本語と英語を切り替えて書き、まとめて送る。保存するまでは、閉じる前に確かめる', async () => {
    expect(asksBeforeUnload()).toBe(false);
    await write('日本語の案内', '新しい決まり');
    await press('英語');
    await write('英語の案内', 'New rules');
    expect(asksBeforeUnload()).toBe(true);
    await press('保存する');
    expect(update).toHaveBeenCalledWith({
      ja: '新しい決まり',
      en: 'New rules',
      startHere: null,
      base: { ...opened, defaults },
    });
    expect(document.body.textContent).toContain('保存しました');
    expect(asksBeforeUnload()).toBe(false);
  });

  it('「初期の文面に戻す」は選んでいる言語だけを戻し、すでに初期の文面なら押せない', async () => {
    await write('英語の案内', 'New rules');
    await press('初期の文面に戻す');
    expect(written('日本語の案内')).toBe('ひな形');
    expect(written('英語の案内')).toBe('New rules');
    expect(button('初期の文面に戻す')?.getAttribute('aria-disabled')).toBe('true');
    await press('保存する');
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ ja: 'ひな形', en: 'New rules' }));
  });

  it('空の言語があれば送らず、その言語の欄を出して知らせる', async () => {
    await write('英語の案内', ' ');
    await press('保存する');
    expect(update).not.toHaveBeenCalled();
    expect(selected()).toBe('英語');
    expect(alertText()).toContain('英語の案内が空です。');
  });

  it('ほかの管理者が先に変えていれば、最新の案内を見せ、書いたものは残す', async () => {
    const current = { ...opened, ja: '先の変更', defaults };
    update.mockRejectedValueOnce(
      new ORPCError('CONFLICT', { status: 409, defined: true, data: { current } }),
    );
    await write('日本語の案内', 'あとの変更');
    await press('保存する');
    expect(document.querySelector('dl')?.textContent).toContain('先の変更');
    expect(written('日本語の案内')).toBe('あとの変更');
    expect(asksBeforeUnload()).toBe(true);
  });

  it('複雑すぎて変換できなければ、短くするよう知らせる', async () => {
    update.mockRejectedValueOnce(new ORPCError('BODY_TOO_COMPLEX', { status: 422, defined: true }));
    await write('日本語の案内', '長い案内');
    await press('保存する');
    expect(alertText()).toContain('案内が長すぎるか複雑すぎるため、保存できませんでした。');
  });

  describe('「はじめての方へ」に表示するノートか本', () => {
    const ID = '018f0000-0000-7000-8000-000000000001';
    const field = () =>
      document.querySelector<HTMLInputElement>('input[placeholder="ノートか本のページの URL"]');
    const fill = (value: string) =>
      act(async () => {
        const input = field();
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
          input,
          value,
        );
        input?.dispatchEvent(new Event('input', { bubbles: true }));
      });

    it('ページの URL で選び、保存すると題のリンクが出る。空にすると外れる', async () => {
      await fill(`https://knowledge.example/books/${ID}`);
      expect(asksBeforeUnload()).toBe(true);
      await press('保存する');
      expect(update).toHaveBeenLastCalledWith(
        expect.objectContaining({ startHere: { kind: 'book', id: ID } }),
      );
      expect(document.querySelector(`a[href="/books/${ID}"]`)?.textContent).toBe(
        '入社したら読む本',
      );
      expect(asksBeforeUnload()).toBe(false);
      await fill('');
      await press('保存する');
      expect(update).toHaveBeenLastCalledWith(expect.objectContaining({ startHere: null }));
      expect(asksBeforeUnload()).toBe(false);
    });

    it('保存中に URL を書き換えたら、まだ保存していないと知らせる', async () => {
      let finish = () => {};
      update.mockImplementationOnce(
        ({ base: _, ...sent }) =>
          new Promise((resolve) => {
            finish = () => resolve({ ...sent, startHereTitle: '', defaults });
          }),
      );
      await fill(`/notes/${ID}`);
      await press('保存する');
      await fill('');
      await act(async () => finish());
      expect(document.body.textContent).toContain('保存中に変更した内容は、まだ保存されていません');
    });

    it('タイトルのないノートでも、リンクの文字が空にならない', async () => {
      update.mockImplementationOnce(async ({ base: _, ...sent }) => ({
        ...sent,
        startHereTitle: '',
        defaults,
      }));
      await fill(`/notes/${ID}`);
      await press('保存する');
      expect(document.querySelector(`a[href="/notes/${ID}"]`)?.textContent).toBe('無題');
    });

    it('ほかの管理者が先に外していたら、外れたもののリンクを残さない', async () => {
      await fill(`/notes/${ID}`);
      await press('保存する');
      const link = () => document.querySelector(`a[href="/notes/${ID}"]`);
      expect(link()).not.toBeNull();
      const current = { ...opened, defaults };
      update.mockRejectedValueOnce(
        new ORPCError('CONFLICT', { status: 409, defined: true, data: { current } }),
      );
      await write('日本語の案内', 'あとの変更');
      await press('保存する');
      expect(document.querySelector('dl')?.textContent).toContain('なし');
      expect(link()).toBeNull();
      expect(field()?.value).toBe(`/notes/${ID}`);
      expect(asksBeforeUnload()).toBe(true);
    });

    it('ノートか本のページでなければ、送らずに直し方を知らせる', async () => {
      await fill('https://knowledge.example/users/alice');
      await press('保存する');
      expect(update).not.toHaveBeenCalled();
      expect(alertText()).toContain('ノートか本のページの URL を入力してください');
    });

    it('選べないものは、選べるものを知らせ、入力を残す', async () => {
      update.mockRejectedValueOnce(
        new ORPCError('START_HERE_UNAVAILABLE', { status: 422, defined: true }),
      );
      await fill(`/notes/${ID}`);
      await press('保存する');
      expect(alertText()).toContain('このノートか本は選べません。');
      expect(field()?.value).toBe(`/notes/${ID}`);
    });
  });
});
