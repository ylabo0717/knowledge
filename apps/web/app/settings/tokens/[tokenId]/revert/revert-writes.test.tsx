// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages } from '../../../../../i18n/testing';
import type { TokenWrite } from '../../../../../lib/api';
import { wasTrashed } from '../../../../../lib/trashed-notes';

const revert = vi.hoisted(() => vi.fn());
vi.mock('../../../../../lib/api', () => ({ browserApi: { me: { tokens: { revert } } } }));
const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));

import { RevertWrites } from './revert-writes';

const note = (id: string, action: TokenWrite['action']) =>
  ({ id, title: `題 ${id}`, action, published: false }) as TokenWrite;
const written = [note('n-new', 'trash'), note('n-old', 'restore')];

let root: Root;
let container: HTMLElement;
const render = (notes: TokenWrite[]) =>
  act(async () =>
    root.render(
      <WithMessages>
        <RevertWrites tokenId="t-1" since={null} notes={notes} none="書き込みはない" />
      </WithMessages>,
    ),
  );
/** 「まとめて戻す」を押し、確かめるダイアログでも押す */
const revertAll = async () => {
  for (const area of ['', '[role=alertdialog] ']) {
    const found = [...document.querySelectorAll<HTMLElement>(`${area}button`)].find(
      (button) => button.textContent === 'まとめて戻す',
    );
    if (found === undefined) throw new Error('「まとめて戻す」がない');
    await act(async () => found.click());
  }
};

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  refresh.mockReset();
  revert.mockReset().mockResolvedValue({ notes: written });
  container = document.createElement('main');
  document.body.append(container);
  root = createRoot(container);
  await render(written);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

it('まとめて戻したら、「戻る」で前の一覧やノートを古いまま出さないよう読み直し、したことは残す', async () => {
  await revertAll();
  expect(refresh).toHaveBeenCalledOnce();
  expect(wasTrashed('n-new')).toBe(true);
  expect(wasTrashed('n-old')).toBe(false);
  // 読み直すと、戻す書き込みはもうない
  await render([]);
  expect(container.querySelector('[role=status]')?.textContent).not.toBe('');
  expect(container.textContent).toContain('題 n-new');
  expect(container.textContent).not.toContain('書き込みはない');
});

it('戻せなければ読み直さない', async () => {
  revert.mockRejectedValue(new Error('届かない'));
  await revertAll();
  expect(refresh).not.toHaveBeenCalled();
});

it('戻す書き込みがなければ、ないことを出す', async () => {
  await render([]);
  expect(container.textContent).toContain('書き込みはない');
});
