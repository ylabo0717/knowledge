import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { readableFeedRevisions } from './feed-rows';

oracleProperty({
  id: 'feed-titles',
  owns: ['lib/feed-rows.ts#readableFeedRevisions'],
  law: {
    statement: '初回公開、改題、再改訂で、読める過去の掲載だけに同じノートの当時の題を対応させる。',
    authority: '#356 R02',
    limits:
      '同じ版番号の2件。読める履歴、取得失敗、非掲載、現在の版を含む。画面のリンクは別途確認。',
  },
  histories: [1, 2, 3].flatMap((current) =>
    [false, true].flatMap((again) =>
      ['全件', '旧版なし', '取得失敗'].map((access) => ({ current, again, access })),
    ),
  ),
  label: ({ current, again, access }) => [current, again ? '再掲' : '初回', access].join('・'),
  model: ({ current, again, access }) => {
    const result: Record<string, Record<number, string>> = { b: { 1: '別の規程' } };
    if (current > 1) {
      result.a = access === '全件' ? { 1: '介護休暇' } : {};
      if (current === 3 && again && access === '全件') result.a[2] = '締切変更';
    }
    return result;
  },
  driver: async ({ current, again, access }, observe) => {
    const rows = [{ note: { id: 'b' }, revision: 1, publishedRevision: 2 }];
    for (let revision = 1; revision <= current; revision++) {
      if (revision === 1 || revision === current || again)
        rows.push({ note: { id: 'a' }, revision, publishedRevision: current });
    }
    try {
      observe(
        '題',
        await readableFeedRevisions(rows, async (id) => {
          if (id === 'b')
            return {
              revisions: [
                { number: 1, title: '別の規程' },
                { number: 2, title: '現行' },
              ],
            };
          if (access === '取得失敗') return null;
          const all = ['介護休暇', '締切変更', '申請先変更']
            .slice(0, current)
            .map((title, index) => ({ number: index + 1, title }));
          return { revisions: access === '全件' ? all : all.slice(-1) };
        }),
      );
    } catch (error) {
      observe('題', String(error));
    }
  },
  check: (_, trace, expected) => differs('題', '公開版との対応', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '読めない版に現在の題を付ける',
      history: { enumerated: '3・初回・旧版なし' },
      law: '公開版との対応',
      corrupt: () => [
        { checkpoint: '題', value: { a: { 1: '申請先変更' }, b: { 1: '別の規程' } } },
      ],
    },
  ],
});
