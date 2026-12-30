import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { attachmentPath, attachmentSource, returnNote } from './attachment-path';

const histories = ['a', 'b'].flatMap((id) =>
  [undefined, 'n_1', 'n-2', '', '../n', 'n?x', 'n#x', 'n&x', ['n', 'm']].map((raw, index) => ({
    id,
    raw,
    index,
  })),
);
oracleProperty({
  id: 'attachment-path',
  owns: ['lib/attachment-path.ts#attachmentPath', 'lib/attachment-path.ts#attachmentSource'],
  law: {
    statement: '添付のIDを保ち、単独のノートIDだけを戻り先に渡す。',
    authority: '#342 N09',
    limits: '異なる添付、参照元なし、区切り文字、複数の指定。閲覧と掲載の確認は添付画面で行う。',
  },
  histories,
  label: ({ id, index }) => [id, index].join('/'),
  model: ({ id, index }) => `/attachments/${id}${['', '?source=n_1', '?source=n-2'][index] ?? ''}`,
  driver: ({ id, raw }, observe) => {
    observe('移動', attachmentPath(id, attachmentSource(raw)));
  },
  check: (_, trace, expected) => differs('移動', '添付と戻り先', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '別のノート',
      history: { enumerated: 'a/1' },
      law: '添付と戻り先',
      corrupt: () => [{ checkpoint: '移動', value: '/attachments/a?source=n-2' }],
    },
  ],
});

const listings = [
  '',
  '[表](/files/a/a.csv)',
  '/files/b/a.csv',
  '参照 [**表**](/FILES/A/a.csv?x=1 "説明")',
  null,
  '/files/ab/a.csv',
  undefined,
  '/other/a/a.csv',
];
oracleProperty({
  id: 'attachment-return',
  owns: ['lib/attachment-path.ts#returnNote'],
  law: {
    statement:
      '添付が読めても、参照元を読めない場合や現在の本文から外れた場合、元のノートへのリンクは出さない。',
    authority: '#342 N09',
    limits:
      '出典なし、掲載中（強調・大文字・説明付きも含む）、別の添付、掲載終了、取得失敗。閲覧権限の変更は実画面でも確認。',
  },
  histories: [undefined, 'n', 'm'].flatMap((source) =>
    listings.map((markdown, index) => ({ source, markdown, index })),
  ),
  label: ({ source, index }) => [source, index].join('/'),
  model: ({ source, index }) => ({
    back: source && (index === 1 || index === 3) ? source : null,
    requested: source ? [source] : [],
  }),
  driver: async ({ source, markdown }, observe) => {
    const requested: string[] = [];
    try {
      const value = await returnNote('a', source, async (note) => {
        requested.push(note);
        if (markdown === null) throw new Error('取得できません');
        return markdown;
      });
      observe('閲覧', { back: value ?? null, requested });
    } catch (error) {
      observe('閲覧', { error: String(error) });
    }
  },
  check: (_, trace, expected) => differs('閲覧', '戻り先', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '掲載をやめたノート',
      history: { enumerated: 'n/0' },
      law: '戻り先',
      corrupt: () => [{ checkpoint: '閲覧', value: { back: 'n', requested: ['n'] } }],
    },
  ],
});
