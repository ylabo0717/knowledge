// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages } from '../../../i18n/testing';

vi.mock('next/navigation', () => ({ useRouter: () => ({}) }));
vi.mock('../../../lib/api', () => {
  const lost = async () => {
    throw new TypeError('Failed to fetch');
  };
  return { browserApi: { notes: { like: lost, unlike: lost } } };
});

import { LikeButton, LikeScope } from './like-button';

let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  root = createRoot(document.body);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

it.each([
  { liked: false, message: 'いいねできませんでした' },
  { liked: true, message: 'いいねを取り消せませんでした' },
])(
  '届かなければ、押した操作（liked: $liked）ができなかったことを伝え、状態を変えない',
  async ({ liked, message }) => {
    await act(async () =>
      root.render(
        <WithMessages>
          <LikeScope id="n-1" initial={{ count: 3, liked }} canLike hint={null}>
            <LikeButton place="bottom" />
          </LikeScope>
        </WithMessages>,
      ),
    );
    await act(async () => document.querySelector('button')?.click());
    expect(document.querySelector('[role=alert]')?.textContent).toContain(message);
    expect(document.querySelector('button')?.getAttribute('aria-pressed')).toBe(String(liked));
  },
);
