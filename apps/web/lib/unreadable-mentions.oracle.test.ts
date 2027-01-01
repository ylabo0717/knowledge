import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { unreadableMentions } from './audience';

const PEOPLE = ['a', 'b'] as const;
const person = (handle: string) => ({
  id: `u-${handle}`,
  handle,
  displayName: handle,
  disabled: false,
});
/** 1 人ずつの、呼んだか・指定読者か・共同編集者かの組み合わせ（0〜7） */
const SIDES = Array.from({ length: 8 }, (_, bits) => ({
  called: (bits & 1) !== 0,
  reader: (bits & 2) !== 0,
  coEditor: (bits & 4) !== 0,
}));

oracleProperty({
  id: 'unreadable-mentions',
  owns: ['lib/audience.ts#unreadableMentions'],
  law: {
    statement:
      '「指定した人だけ」のノートでは、呼んだ人のうち指定読者でも共同編集者でもない人を、呼んだ順にすべて挙げる。読める人と呼んでいない人は挙げない。全員に公開するノートと非公開のノートでは、だれも挙げない。',
    authority: 'issue #531 の完了条件 1・4',
    limits: '公開範囲 3 通りと、2 人それぞれの 8 通り。持ち主は API（previewMarkdown）が先に除く。',
  },
  histories: (['public', 'restricted', 'private'] as const).flatMap((visibility) =>
    SIDES.flatMap((a, i) => SIDES.map((b, j) => ({ visibility, sides: [a, b], key: `${i}${j}` }))),
  ),
  label: ({ visibility, key }) => `${visibility}・${key}`,
  model: ({ visibility, sides }) =>
    visibility !== 'restricted'
      ? []
      : PEOPLE.filter((_, i) => {
          const side = sides[i];
          return side?.called === true && !side.reader && !side.coEditor;
        }),
  driver: ({ visibility, sides }, observe) => {
    const pick = (role: 'called' | 'reader' | 'coEditor') =>
      PEOPLE.filter((_, i) => sides[i]?.[role]).map(person);
    observe(
      '読めない人',
      unreadableMentions(pick('called'), {
        visibility,
        readers: pick('reader'),
        coEditors: pick('coEditor'),
      }).map(({ handle }) => handle),
    );
  },
  check: (_, trace, expected) =>
    differs('読めない人', '呼んだのに読めない人だけを挙げる', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '共同編集者を、読めない人に挙げる',
      history: { enumerated: 'restricted・50' },
      law: '呼んだのに読めない人だけを挙げる',
      corrupt: () => [{ checkpoint: '読めない人', value: ['a'] }],
    },
  ],
});
