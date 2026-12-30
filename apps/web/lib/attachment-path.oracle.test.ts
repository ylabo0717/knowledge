import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { attachmentPath, attachmentSource } from './attachment-path';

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
