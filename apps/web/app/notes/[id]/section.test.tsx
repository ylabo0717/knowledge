// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages } from '../../../i18n/testing';
import { SectionRetry, useSection } from './section';

const router = vi.hoisted(() => ({ bfcacheId: 'first', refresh: () => {} }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));

let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  router.bfcacheId = 'first';
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

const page = (failed: boolean) => (
  <WithMessages>
    <main>
      <h1>ノート</h1>
      <section aria-labelledby="comments">
        <h2 id="comments">コメント</h2>
        {failed && (
          <SectionRetry pending={false} onRetry={() => root.render(page(false))}>
            読み込めませんでした。
          </SectionRetry>
        )}
      </section>
    </main>
  </WithMessages>
);

it('読み込み直せて案内が消えたら、フォーカスを欄の見出しに移す', async () => {
  await act(async () => root.render(page(true)));
  const button = document.querySelector('button');
  button?.focus();
  await act(async () => button?.click());
  expect(document.querySelector('button')).toBeNull();
  expect(document.activeElement?.id).toBe('comments');
});

it('待っている間にほかへ移っていたら、フォーカスを動かさない', async () => {
  await act(async () => root.render(page(true)));
  await act(async () => document.querySelector('button')?.click());
  expect(document.activeElement).toBe(document.body);
});

type Answer = { resolve: (data: string) => void; reject: (error: Error) => void };

let section: ReturnType<typeof useSection<string>>;
function Section({ load, initial }: { load: () => Promise<string>; initial: string | null }) {
  section = useSection(initial, load);
  return null;
}

/** 応答をテストが返す読み直しを、2 つ重ねて始める */
async function overlapping() {
  const answers: Answer[] = [];
  const load = () =>
    new Promise<string>((resolve, reject) => {
      answers.push({ resolve, reject });
    });
  const open = (initial: string | null) =>
    act(async () => root.render(<Section load={load} initial={initial} />));
  await open('はじめの中身');
  let results: Promise<boolean>[] = [];
  await act(async () => {
    results = [section.reload(), section.reload()];
  });
  const [earlier, later] = answers;
  if (earlier === undefined || later === undefined) throw new Error('読み直しが始まっていない');
  /** リンクでほかのページへ移って戻る */
  const reopen = (initial: string | null) => {
    router.bfcacheId = 'second';
    return open(initial);
  };
  return { earlier, later, results, reopen };
}

it('あとから始めた読み直しが先に取れたら、前に始めた読み直しの失敗も古い中身も使わない', async () => {
  for (const finish of [
    (earlier: Answer) => earlier.reject(new Error('offline')),
    (earlier: Answer) => earlier.resolve('古い中身'),
  ]) {
    const { earlier, later, results } = await overlapping();
    await act(async () => later.resolve('新しい中身'));
    await act(async () => finish(earlier));
    expect(section).toMatchObject({ data: '新しい中身', failed: false, pending: false });
    expect(await Promise.all(results)).toEqual([true, true]);
  }
});

it('あとから始めた読み直しが先に失敗したら、前に始めた読み直しの古い中身で、失敗の知らせを消さない', async () => {
  const { earlier, later, results } = await overlapping();
  await act(async () => later.reject(new Error('offline')));
  await act(async () => earlier.resolve('古い中身'));
  expect(section).toMatchObject({ data: 'はじめの中身', failed: true, pending: false });
  expect(await Promise.all(results)).toEqual([false, false]);
});

it('前に始めた読み直しが先に済んでも、あとから始めた読み直しが済むまでは、読み込み中のまま', async () => {
  const { earlier, later } = await overlapping();
  await act(async () => earlier.resolve('古い中身'));
  expect(section).toMatchObject({ data: '古い中身', pending: true });
  await act(async () => later.resolve('新しい中身'));
  expect(section).toMatchObject({ data: '新しい中身', pending: false });
});

it('開き直して中身が届いたら、その前に始めた読み直しの失敗も古い中身も使わない', async () => {
  const { earlier, later, results, reopen } = await overlapping();
  await reopen('開き直した中身');
  expect(section).toMatchObject({ data: '開き直した中身', pending: false });
  await act(async () => earlier.resolve('古い中身'));
  await act(async () => later.reject(new Error('offline')));
  expect(section).toMatchObject({ data: '開き直した中身', failed: false, pending: false });
  expect(await Promise.all(results)).toEqual([true, true]);
});

it('開き直したときに中身を取れなければ、その前に始めた読み直しの中身を使う', async () => {
  const { later, reopen } = await overlapping();
  await reopen(null);
  expect(section).toMatchObject({ data: 'はじめの中身', failed: true, pending: true });
  await act(async () => later.resolve('新しい中身'));
  expect(section).toMatchObject({ data: '新しい中身', failed: false, pending: false });
});
