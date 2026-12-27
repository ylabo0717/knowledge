// @vitest-environment jsdom
import { globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, type ReactNode, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const router = vi.hoisted(() => ({ bfcacheId: 'first' }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));

import { SteadyBoundary } from './steady-boundary';

/** 届いた値で始め、あとは自分で持つ欄 */
function Field({ initial }: { initial: string }) {
  const [value] = useState(initial);
  return <p>{value}</p>;
}

let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  router.bfcacheId = 'first';
  root = createRoot(document.body);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});
const show = (children: ReactNode, props: { ready?: boolean; keepsInput?: boolean } = {}) =>
  act(async () =>
    root.render(
      <SteadyBoundary ready fallback="読み込み中" {...props}>
        {children}
      </SteadyBoundary>,
    ),
  );

it('隠れて残っていた画面を開き直したら、中身を作り直し、いま届いた値で始める', async () => {
  await show(<Field initial="非公開" />);
  router.bfcacheId = 'second';
  await show(<Field initial="公開" />);
  expect(document.body.textContent).toBe('公開');
});

it('開き直したときは、中身を待つかも決め直す', async () => {
  await show(<Field initial="前" />);
  router.bfcacheId = 'second';
  await show(new Promise<string>(() => {}), { ready: false });
  expect(document.body.textContent).toBe('読み込み中');
});

it('同じ画面のまま読み直したときと、戻る・進むで戻ったときは、中の状態を残す', async () => {
  await show(<Field initial="書きかけ" />);
  await show(<Field initial="届いた値" />, { ready: false });
  expect(document.body.textContent).toBe('書きかけ');
});

it('書きかけを残す画面は、開き直しても作り直さない', async () => {
  await show(<Field initial="書きかけ" />, { keepsInput: true });
  router.bfcacheId = 'second';
  await show(<Field initial="届いた値" />, { keepsInput: true });
  expect(document.body.textContent).toBe('書きかけ');
});

it('どのページも、中身をこの部品（SkeletonWhenSlow）か FreshOnOpen に入れ、書きかけを残すのはコメントと管理用の文面だけにする', () => {
  // 状態を持つ部品がないか、ログインの前後にページごと読み込み直すので、残った画面を開き直すことがない
  const exempt = [
    'login/link/page.tsx',
    'login/page.tsx',
    'usage-records/page.tsx',
    'welcome/page.tsx',
  ];
  const pages = globSync('**/page.tsx', { cwd: import.meta.dirname }).map((path) => ({
    path: path.replaceAll('\\', '/'),
    source: readFileSync(join(import.meta.dirname, path), 'utf8'),
  }));
  expect(pages.length).toBeGreaterThan(exempt.length);
  expect(
    pages
      .filter(({ source }) => !/<(SkeletonWhenSlow|FreshOnOpen)\b/.test(source))
      .map(({ path }) => path)
      .sort(),
  ).toEqual(exempt);
  expect(
    pages
      .filter(({ source }) => /\bkeepsInput\b/.test(source))
      .map(({ path }) => path)
      .sort(),
  ).toEqual([
    'admin/settings/about/page.tsx',
    'admin/settings/announcement/page.tsx',
    'admin/settings/mail-templates/[kind]/page.tsx',
    'notes/[id]/page.tsx',
  ]);
});
