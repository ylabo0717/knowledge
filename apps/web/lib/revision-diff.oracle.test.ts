import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { losesTag, republished } from './revision-diff';

oracleProperty({
  id: 'revision-visibility',
  owns: ['lib/revision-diff.ts#losesTag', 'lib/revision-diff.ts#republished'],
  law: {
    statement:
      '既存タグが消える場合だけフォローへの影響を示し、初回と違う時刻の公開は同じ分でも改訂として示す。',
    authority: '#357 R07 R09',
    limits:
      '公開中の2タグから削除・追加・並べ替え・表記変更、初回から翌分まで。表示とフォロー後の取得は別に確認。',
  },
  histories: [
    { tags: [], removed: true },
    { tags: ['PDF'], removed: true },
    { tags: ['規程', '案内'], removed: true },
    { tags: ['PDF', '規程'], removed: false },
    { tags: ['規程', 'PDF'], removed: false },
    { tags: ['pdf', '規程'], removed: false },
    { tags: ['規程', 'PDF', '案内'], removed: false },
  ].flatMap(({ tags, removed }) =>
    ['00:00:00.000', '00:00:00.001', '00:00:59.999', '00:01:00.000'].map((time) => ({
      tags,
      removed,
      time,
    })),
  ),
  label: ({ tags, time }) => [...tags, time].join('・'),
  model: ({ removed, time }) => [removed, time !== '00:00:00.000'],
  driver: ({ tags, time }, observe) => {
    try {
      observe('案内', [
        losesTag(['PDF', '規程'], tags),
        republished({
          firstPublishedAt: '2026-12-01T00:00:00.000Z',
          updatedAt: `2026-12-01T${time}Z`,
        }),
      ]);
    } catch (e) {
      observe('案内', String(e));
    }
  },
  check: (_, trace, expected) => differs('案内', '変更の識別', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '大文字と小文字の差を削除と間違える',
      history: { enumerated: 'pdf・規程・00:00:00.001' },
      law: '変更の識別',
      corrupt: () => [{ checkpoint: '案内', value: [true, true] }],
    },
    {
      name: '同じ分の更新を見逃す',
      history: { enumerated: '00:00:00.001' },
      law: '変更の識別',
      corrupt: () => [{ checkpoint: '案内', value: [true, false] }],
    },
  ],
});
