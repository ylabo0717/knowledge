import type { ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { WithMessages } from '../../../../i18n/testing';
import { RevisionMeta } from './revision-meta';

const revision: ComponentProps<typeof RevisionMeta>['revision'] = {
  number: 1,
  title: '題',
  author: { id: 'u1', handle: 'taro', displayName: '太郎', disabled: false },
  authorType: 'human',
  trigger: 'publish',
  createdAt: '2026-12-01T00:00:00Z',
  startedAt: '2026-12-01T00:00:00Z',
  endedAt: '2026-12-01T00:00:00Z',
  charsAdded: 3,
  charsRemoved: 0,
};
const shown = (props: Pick<ComponentProps<typeof RevisionMeta>, 'published' | 'visibility'>) =>
  renderToStaticMarkup(
    <WithMessages>
      <RevisionMeta revision={revision} {...props} />
    </WithMessages>,
  );

it('いま読む画面に出る版に印を付ける。非公開ならほかの人に見えないので「公開中」とは書かない', () => {
  expect(shown({ published: true, visibility: 'public' })).toContain('公開中');
  const closed = shown({ published: true, visibility: 'private' });
  expect(closed).toContain('確定済み');
  expect(closed).not.toContain('公開中');
  // きっかけは、非公開のまま確定した版にも出る
  expect(closed).toContain('公開・確定');
  expect(shown({ published: false, visibility: 'private' })).not.toContain('確定済み');
});
