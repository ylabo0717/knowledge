// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages } from '../../../i18n/testing';

const api = vi.hoisted(() => ({ connections: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({}) }));
vi.mock('../../../lib/api', () => ({ browserApi: { notes: api } }));

import { Connections } from './connections';

let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  // jsdom にない
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  document.body.innerHTML =
    '<div class="note-body"><button class="connections-button" type="button"></button></div><div id="root"></div>';
  root = createRoot(document.querySelector('#root') as HTMLElement);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

const linked = (id: string, status: 'normal' | 'outdated') => ({
  kind: 'references',
  direction: 'outgoing',
  scope: 'note',
  note: {
    id,
    title: '復旧手順',
    author: { id: 'u-1', handle: 'sato', displayName: '佐藤', disabled: false },
    visibility: 'public',
    status,
    url: `/notes/${id}`,
  },
  evidence: null,
});

it('書いた人が古いとした相手は、題のリンクの名前に「古い情報」が入る。印のない相手には入らない', async () => {
  api.connections.mockResolvedValue({
    source: { id: 'n-1', title: '入口', url: '/notes/n-1', revision: 1, heading: null },
    relations: [linked('old', 'outdated'), linked('new', 'normal')],
    suggestions: [],
    typedRelations: [],
    truncated: false,
  });
  await act(async () =>
    root.render(
      <WithMessages>
        <Connections id="n-1" revision={1} />
      </WithMessages>,
    ),
  );
  await act(async () => document.querySelector<HTMLElement>('.connections-button')?.click());
  const names = [...document.querySelectorAll('a')].map((a) => a.textContent?.trim());
  expect(names).toEqual(['復旧手順 古い情報', '復旧手順']);
});
