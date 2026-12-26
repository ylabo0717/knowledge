// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages } from '../../../i18n/testing';
import type { Webhook } from '../../../lib/api';

vi.mock('../../../lib/api', () => ({
  browserApi: { admin: { webhooks: { delete: async () => undefined } } },
}));
/** 一覧の読み直し。消した行が消える */
const refresh = vi.hoisted(() => ({ current: () => {} }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: () => refresh.current() }),
}));

import { DeleteWebhookButton } from './delete-webhook-button';

const webhook = { id: 'w-1', url: 'https://example.com/hook' } as Webhook;

let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

it('削除して行が消えたら、フォーカスを一覧の見出しに移す', async () => {
  const list = (webhooks: Webhook[]) => (
    <WithMessages>
      <h2 id="webhook-list" tabIndex={-1}>
        送り先
      </h2>
      {webhooks.map((each) => (
        <DeleteWebhookButton key={each.id} webhook={each} headingId="webhook-list" />
      ))}
    </WithMessages>
  );
  await act(async () => root.render(list([webhook])));
  refresh.current = () => root.render(list([]));
  await act(async () => document.querySelector('button')?.click());
  await act(async () =>
    document.querySelector<HTMLElement>('[role=alertdialog] button:last-of-type')?.click(),
  );
  expect(document.querySelector('button')).toBeNull();
  expect(document.activeElement?.id).toBe('webhook-list');
});
