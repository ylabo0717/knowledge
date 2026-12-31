// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages } from '../../../i18n/testing';

const api = vi.hoisted(() => ({ connections: vi.fn() }));
const router = vi.hoisted(() => ({ bfcacheId: 'first' }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));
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
        <Connections id="n-1" revision={1} manages={false} />
      </WithMessages>,
    ),
  );
  await act(async () => document.querySelector<HTMLElement>('.connections-button')?.click());
  const names = [...document.querySelectorAll('a')].map((a) => a.textContent?.trim());
  expect(names).toEqual(['復旧手順 古い情報', '復旧手順']);
});

it('同じ題の節が 2 つある相手に、種類・条件・文が同じ関係を付けても、React の key が重ならない', async () => {
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  const text = '戻す前に、いまの状態を控える。';
  const typed = (anchor: string) => ({
    id: anchor,
    kind: 'exception_to',
    direction: 'incoming',
    condition: null,
    note: linked('b', 'normal').note,
    sourceEvidence: { noteId: 'b', revision: 1, heading: { text: '手順', anchor }, text },
    targetEvidence: { noteId: 'n-1', revision: 1, heading: null, text: '元に戻す。' },
  });
  api.connections.mockResolvedValue({
    source: { id: 'n-1', title: '入口', url: '/notes/n-1', revision: 1, heading: null },
    relations: [],
    suggestions: [],
    typedRelations: [typed('手順'), typed('手順-1')],
    truncated: false,
  });
  await act(async () =>
    root.render(
      <WithMessages>
        <Connections id="n-1" revision={1} manages={false} />
      </WithMessages>,
    ),
  );
  await act(async () => document.querySelector<HTMLElement>('.connections-button')?.click());
  const shown = document.body.textContent?.split(text).length;
  const errors = logged.mock.calls.map(([message]) => String(message));
  logged.mockRestore();
  expect(shown).toBe(3);
  expect(errors.filter((message) => message.includes('same key'))).toEqual([]);
});

it('ほかのノートが付けた関係だけに、ノートの持ち主だけが「このノートから外す」を使える', async () => {
  const evidence = (noteId: string) => ({ noteId, revision: 1, heading: null, text: '文。' });
  const typed = (id: string, direction: 'incoming' | 'outgoing') => ({
    id,
    kind: 'exception_to',
    direction,
    condition: null,
    note: linked('b', 'normal').note,
    sourceEvidence: evidence(direction === 'incoming' ? 'b' : 'n-1'),
    targetEvidence: evidence(direction === 'incoming' ? 'n-1' : 'b'),
  });
  api.connections.mockResolvedValue({
    source: { id: 'n-1', title: '入口', url: '/notes/n-1', revision: 1, heading: null },
    relations: [linked('new', 'normal')],
    suggestions: [],
    typedRelations: [typed('r1', 'incoming'), typed('r2', 'outgoing')],
    truncated: false,
  });
  const buttons = async (manages: boolean) => {
    await act(async () =>
      root.render(
        <WithMessages>
          <Connections key={String(manages)} id="n-1" revision={1} manages={manages} />
        </WithMessages>,
      ),
    );
    await act(async () => document.querySelector<HTMLElement>('.connections-button')?.click());
    return [...document.querySelectorAll('button')].filter(
      (button) => button.textContent === 'このノートから外す',
    ).length;
  };
  expect(await buttons(false)).toBe(0);
  expect(await buttons(true)).toBe(1);
});

it('面を開いたままほかのページへ移り、リンクで開き直すと、面を閉じている', async () => {
  api.connections.mockResolvedValue({
    source: { id: 'n-1', title: '入口', url: '/notes/n-1', revision: 1, heading: null },
    relations: [linked('new', 'normal')],
    suggestions: [],
    typedRelations: [],
    truncated: false,
  });
  const render = () =>
    root.render(
      <WithMessages>
        <Connections id="n-1" revision={1} manages={false} />
      </WithMessages>,
    );
  await act(async () => render());
  await act(async () => document.querySelector<HTMLElement>('.connections-button')?.click());
  const expanded = () =>
    document.querySelector('.connections-button')?.getAttribute('aria-expanded');
  expect(expanded()).toBe('true');
  router.bfcacheId = 'second';
  await act(async () => render());
  expect(expanded()).toBe('false');
});
