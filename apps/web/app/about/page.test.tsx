import { prerender } from 'react-dom/static';
import { expect, it, vi } from 'vitest';
import { WithMessages, wordsIn } from '../../i18n/testing';

const siteGuide = vi.hoisted(() => vi.fn());
const me = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('../../lib/api-server', async (original) => ({
  ...(await original<typeof import('../../lib/api-server')>()),
  serverApi: async () => ({ siteGuide, me }),
}));
vi.mock('next-intl/server', () => ({
  getTranslations: async (namespace: Parameters<typeof wordsIn>[0]) => wordsIn(namespace),
  getLocale: async () => 'en',
  getMessages: async () => ({}),
}));
vi.mock('next/navigation', async (original) => ({
  ...(await original<typeof import('next/navigation')>()),
  useRouter: () => ({}),
}));

vi.mock('./seen-recorder', () => ({
  SeenRecorder: ({ recorded }: { recorded: boolean }) => <i data-recorded={recorded} />,
}));

import SiteGuidePage from './page';

async function show(
  role: 'member' | 'admin',
  updatedAt: string | null,
  html = '<h2>Purpose</h2>',
  siteGuideSeen = false,
  startHere: unknown = null,
) {
  siteGuide.mockResolvedValue({ html, updatedAt, startHere });
  me.get.mockResolvedValue({ role, siteGuideSeen });
  const { prelude } = await prerender(
    <WithMessages>
      <SiteGuidePage />
    </WithMessages>,
  );
  return new Response(prelude).text();
}

it('画面の言語の案内を読み、見出しの下に出す。管理者が変えていれば、その日時も出す', async () => {
  const template = await show('member', null);
  expect(template).toMatch(/<h1[^>]*>このサイトについて<\/h1>.*Purpose/s);
  expect(template).not.toContain('管理者が更新');
  expect(siteGuide).toHaveBeenCalledWith({ locale: 'en' });
  expect(await show('member', '2026-12-27T10:00:00+09:00')).toContain('管理者が更新');
});

it('編集のリンクは、管理者にだけ出す', async () => {
  const link = 'href="/admin/settings/about"';
  expect(await show('member', null)).not.toContain(link);
  expect(await show('admin', null)).toContain(link);
});

it('本文の言語は、画面の言葉を埋める前の案内で決める', async () => {
  const html =
    '<h2 id="purpose">Purpose</h2><pre><code>npm ci</code></pre><button type="button" class="code-copy"></button>';
  expect(await show('member', null, html)).toMatch(/<div(?=[^>]*note-body)[^>]* lang="en"/);
});

it('ほかのタブや端末で見た記録があっても、開いたことをこのタブに伝える（「戻る」で出るトップからもカードを消す）', async () => {
  expect(await show('member', null)).toContain('data-recorded="false"');
  expect(await show('member', null, '<h2>Purpose</h2>', true)).toContain('data-recorded="true"');
});

it('最初に読むノートか本がある間は、開いただけではトップのカードを消さない。閉じた記録があれば、このタブからも消す', async () => {
  const start = { kind: 'book', id: 'b-1', title: '最初に読む本' };
  const html = '<h2>Purpose</h2>';
  expect(await show('member', null, html, false, start)).not.toContain('data-recorded');
  expect(await show('member', null, html, true, start)).toContain('data-recorded="true"');
});
