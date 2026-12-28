// @vitest-environment jsdom
import { act, type ReactNode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { WithMessages, wordsIn } from '../../../../i18n/testing';
import { writerSignedIn } from '../../../../lib/signed-in';

vi.mock('../../../../lib/page-title', () => ({}));
vi.mock('next-intl/server', () => ({ getTranslations: async () => wordsIn('OwnNotes') }));
vi.mock('../../../skeleton-when-slow', () => ({
  SkeletonWhenSlow: ({ content }: { content: ReactNode }) => <Suspense>{content}</Suspense>,
}));
vi.mock('../../../notes/[id]/edit/edit-view', () => ({
  editView: async () => ({ userId: 'u', editor: <p>編集欄の位置</p> }),
}));
vi.mock('../own-notes', () => ({
  ownNotesView: async () => ({ filters: 'タグの候補', search: '検索した言葉', list: '原稿の一覧' }),
}));

import OwnNotePage from './page';

afterEach(() => vi.unstubAllGlobals());

it('書いている人が替わったら、編集中のノートの隣にある一覧、絞り込みと検索欄を隠す', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <WithMessages>
        <OwnNotePage params={Promise.resolve({ id: 'n-1' })} searchParams={Promise.resolve({})} />
      </WithMessages>,
    );
  });
  const original = container.textContent;
  expect(original).toContain('タグの候補');
  expect(original).toContain('検索した言葉');
  expect(original).toContain('原稿の一覧');
  await act(async () => writerSignedIn('v', true));
  expect(container.textContent).not.toMatch(/タグの候補|検索した言葉|原稿の一覧/);
  expect(container.textContent).toContain('編集欄の位置');
  await act(async () => writerSignedIn('u', true));
  expect(container.textContent).toBe(original);
  await act(async () => root.unmount());
});
