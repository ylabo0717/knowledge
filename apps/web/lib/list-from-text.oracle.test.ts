import { linkCardExcludedHost } from '@knowledge/contract';
import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { listFromText } from './list-from-text';

/** 1 行に書いたものと、除くサイトのホスト。サイトとして読めなければ null */
const written: Record<string, string | null> = {
  'example.com': 'example.com',
  '  ＥＸＡＭＰＬＥ．Com. ': 'example.com',
  'https://example.com/path?q=1,2#x': 'example.com',
  // 座標のようなカンマと数は、2 つ目のサイトではない
  'https://example.com/@35.6,139.7,15z': 'example.com',
  'HTTP://user:pass@Example.com:8080': 'example.com',
  'http://%65xample.com/': 'example.com',
  'www.example.com': 'www.example.com',
  'my_site-1.example': 'my_site-1.example',
  '例え.jp': 'xn--r8jz45g.jp',
  '例え。jp': 'xn--r8jz45g.jp',
  'https://例え。jp/': 'xn--r8jz45g.jp',
  'xn--r8jz45g.jp': 'xn--r8jz45g.jp',
  '93.184.216.34': '93.184.216.34',
  '93.184.216.34.': '93.184.216.34',
  'https://[2606:2800:0::1]/': '[2606:2800::1]',
  '[2606:2800:0::1]': '[2606:2800::1]',
  [`${'a'.repeat(63)}.`.repeat(3) + 'a'.repeat(61)]:
    `${'a'.repeat(63)}.`.repeat(3) + 'a'.repeat(61),
  [`${'a'.repeat(63)}.`.repeat(3) + 'a'.repeat(62)]: null,
  // ドットのない名前は外のサイトではなく、com なら .com のすべてに当たる
  youtube: null,
  'https://localhost/': null,
  com: null,
  '*.example.com': null,
  'https://*.example.com/': null,
  '.example.com': null,
  'example..com': null,
  'example.com..': null,
  '.': null,
  'exa mple.com': null,
  'exa\tmple.com': null,
  'example.com、example.org': null,
  // 1 行に 2 つ書いたとき、どちらかだけを黙って残さない
  'https://example.com、https://example.org': null,
  'https://example.com/、https://example.org/': null,
  'https://example.com/，example.org': null,
  'https://example.com,https://example.org': null,
  'https://example.com/,https://example.org/': null,
  'https://example.com/ https://example.org/': null,
  'https://example.com/,example.org': null,
  'https://example.com/path,www.example.org/': null,
  'https://example.com/,例え。jp': null,
  'https://example.com/,ｅｘａｍｐｌｅ．ｏｒｇ:443/': null,
  'https://example.com/,93.184.216.34': null,
  'https://example.com/,[2606:2800:0::1]:443': null,
  'https://example.com/a,b,example.org?q=1': null,
  'example.com/path': null,
  'example.com:443': null,
  'user@example.com': null,
  '%65xample.com': null,
  '例え・例.jp': null,
  'ftp://example.com/': null,
  'https://': null,
  // ブラウザーは、別のアドレス（8.0.0.1・192.168.0.1・0.0.0.1）に読み替える
  '010.0.0.1': null,
  '192.168.1': null,
  '1': null,
  '1.2.3.4.5': null,
};
const lines = Object.keys(written);

oracleProperty({
  id: 'excluded-sites',
  owns: ['lib/list-from-text.ts#listFromText'],
  law: {
    statement:
      'カードにしないサイトの欄は、1 行に 1 つを、ブラウザーがつなぐホストの名前にそろえ、重なりを 1 つにする。サイトとして読めない行があれば、別のホストに読み替えず、その行を書いたまま伝える。そろえたものをもう一度そろえても変わらない。',
    authority: '依頼「カードにしないサイトを選べる」と linkCardExcludedHost のコメント',
    limits: '2 行まで。件数の上限は settings-form.test.tsx と API のテストで確かめる。',
  },
  histories: [
    [],
    ...lines.map((line) => [line]),
    ...lines.flatMap((a) => lines.map((b) => [a, '', b])),
  ],
  label: (rows) => JSON.stringify(rows.map((row) => row.slice(-20))),
  model: (rows) => {
    const texts = rows.filter((row) => row !== '');
    const invalid = texts.find((row) => written[row] === null);
    if (invalid !== undefined) return [{ invalid: invalid.trim() }];
    const items = [...new Set(texts.map((row) => written[row]))];
    return [{ items }, { items }];
  },
  driver: (rows, observe) => {
    try {
      const first = listFromText(rows.join('\r\n'), /\n/, linkCardExcludedHost);
      observe('サイト', [
        first,
        ...('items' in first
          ? [listFromText(first.items.join('\n'), /\n/, linkCardExcludedHost)]
          : []),
      ]);
    } catch (error) {
      observe('サイト', String(error));
    }
  },
  check: (_, trace, expected) =>
    differs('サイト', 'そろえたサイト', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '別のアドレスに読み替える',
      history: { enumerated: '["010.0.0.1"]' },
      law: 'そろえたサイト',
      corrupt: () => [
        { checkpoint: 'サイト', value: [{ items: ['8.0.0.1'] }, { items: ['8.0.0.1'] }] },
      ],
    },
  ],
});
