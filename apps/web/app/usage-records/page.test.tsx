import { prerender } from 'react-dom/static';
import { expect, it, vi } from 'vitest';
import { WithMessages, wordsIn } from '../../i18n/testing';
import type { UsageRecordSettings } from '../../lib/api';

const usageRecordSettings = vi.hoisted(() => vi.fn());
vi.mock('server-only', () => ({}));
vi.mock('../../lib/api-server', () => ({ serverApi: async () => ({ usageRecordSettings }) }));
vi.mock('next-intl/server', () => ({
  getTranslations: async (namespace: Parameters<typeof wordsIn>[0]) => wordsIn(namespace),
}));

import UsageRecordsPage from './page';

async function shown(settings: UsageRecordSettings): Promise<string> {
  usageRecordSettings.mockResolvedValueOnce(settings);
  const { prelude } = await prerender(<WithMessages>{await UsageRecordsPage()}</WithMessages>);
  return (await new Response(prelude).text()).replace(/<[^>]*>/g, '');
}

it('言葉も含めて期限なく残すなら、そのとおりに説明する', async () => {
  const text = await shown({ keepSearchWords: true, retentionDays: null });
  expect(text).toContain('検索した言葉と、その結果から開いたノート');
  expect(text).toContain('誰が検索したかは表示されません');
  expect(text.indexOf('管理者が分析に使う AI にも')).toBeGreaterThan(
    text.indexOf('検索された言葉も'),
  );
  expect(text).toContain('期限はなく');
  expect(text).toContain('最終ログイン日時を確認できます');
  expect(text).not.toContain('過ぎると削除します');
});

it.each([
  [90, '90 日'],
  [365, '1 年'],
  [1095, '3 年'],
] as const)(
  '言葉を残さず、%i 日で消すなら、そのとおりに説明する',
  async (retentionDays, period) => {
    const text = await shown({ keepSearchWords: false, retentionDays });
    expect(text).toContain('検索した言葉は記録しません');
    expect(text).toContain('管理者が分析に使う AI にも');
    expect(text).not.toContain('誰が検索したかは表示されません');
    expect(text).toContain(`記録は ${period}を過ぎると削除します`);
    expect(text).not.toContain('期限はなく');
  },
);
