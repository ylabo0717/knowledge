// @vitest-environment jsdom

import { ORPCError } from '@orpc/client';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WithMessages } from '../../../../i18n/testing';
import type { UsageRecordSettings } from '../../../../lib/api';

const update = vi.hoisted(() => vi.fn());
vi.mock('../../../../lib/api', () => ({ browserApi: { admin: { usageRecords: { update } } } }));

import { UsageRecordsForm } from './usage-records-form';

let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  update.mockReset();
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});
const show = (initial: UsageRecordSettings) =>
  act(async () =>
    root.render(
      <WithMessages>
        <UsageRecordsForm initial={initial} />
      </WithMessages>,
    ),
  );
const save = () => act(async () => document.querySelector('form')?.requestSubmit());

describe('UsageRecordsForm', () => {
  it.each<UsageRecordSettings>([
    { keepSearchWords: true, retentionDays: null },
    { keepSearchWords: false, retentionDays: 90 },
    { keepSearchWords: true, retentionDays: 1095 },
  ])('選んである残し方（%o）を、そのまま送る', async (settings) => {
    update.mockResolvedValueOnce(settings);
    await show(settings);
    await save();
    expect(update).toHaveBeenCalledWith({ ...settings, base: settings });
    expect(document.body.textContent).toContain('保存しました');
  });

  it('ほかの管理者が先に変えていたら、保存せずに最新の設定を見せる', async () => {
    const current: UsageRecordSettings = { keepSearchWords: false, retentionDays: 365 };
    update.mockRejectedValueOnce(
      new ORPCError('CONFLICT', { defined: true, status: 409, data: { current } }),
    );
    await show({ keepSearchWords: true, retentionDays: null });
    await save();
    expect([...document.querySelectorAll('dd')].map((dd) => dd.textContent)).toEqual([
      '記録しない',
      '1 年',
    ]);
  });
});
