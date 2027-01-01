// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it } from 'vitest';
import { MoreActions } from './more-actions';

it('「その他の操作」を押すたびに、たたんだ操作を出したり隠したりする', () => {
  const root = createRoot(document.body.appendChild(document.createElement('div')));
  act(() =>
    root.render(
      <MoreActions label="その他の操作">
        <a href="/notes/n-1/revisions">履歴</a>
      </MoreActions>,
    ),
  );
  const button = document.querySelector('button');
  const folded = document.querySelector('a')?.parentElement;
  const shown = () => [
    button?.getAttribute('aria-expanded'),
    !folded?.classList.contains('hidden'),
  ];
  expect(button?.textContent).toBe('その他の操作');
  expect(button?.getAttribute('aria-controls')).toBe(folded?.id);
  expect(shown()).toEqual(['false', false]);

  act(() => button?.click());
  expect(shown()).toEqual(['true', true]);

  act(() => button?.click());
  expect(shown()).toEqual(['false', false]);
  act(() => root.unmount());
});
