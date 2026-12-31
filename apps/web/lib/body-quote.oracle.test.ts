// @vitest-environment jsdom
import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { vi } from 'vitest';
import { findQuote, passageIn, quoteContext, showQuote, unchangedPrefix } from './body-quote';

const price = '上限は10万円';
const histories = [false, true].flatMap((table) =>
  [0, 32, 40].flatMap((width) =>
    ['先', '後', '単独'].flatMap((place) =>
      ['そのまま', '前に追記', '値を変更'].flatMap((edit) =>
        [false, true].map((struck) => ({ table, width, place, edit, struck })),
      ),
    ),
  ),
);
oracleProperty({
  id: 'quoted-price',
  owns: [
    'lib/body-quote.ts#passageIn',
    'lib/body-quote.ts#findQuote',
    'lib/body-quote.ts#strikeRanges',
  ],
  law: {
    statement:
      '同じ版なら選んだ位置に戻る。改訂でほかの条件にしか金額が残らなければ移らない。本文と表で取り消した部分を区別する。',
    authority: 'GitHub #352 Q01〜03 と verify-knowledge の web-comments-quote',
    limits:
      '二つの工区または単独の工区で、金額の範囲に一つの取消線。末尾追記を確認できない場合は改訂前の位置を使わない。',
  },
  histories,
  label: ({ table, width, place, edit, struck }) =>
    [table ? '表' : '本文', width, place, edit, struck ? '取消' : '有効'].join('・'),
  model: ({ place, width, edit, struck }) => {
    const original = 2 + width + (place === '後' ? 3 + width * 2 + price.length : 0);
    return {
      文: price,
      取消: struck ? [[3, 7]] : [],
      移動先:
        edit === 'そのまま'
          ? original
          : edit === '前に追記' && place === '単独'
            ? original + 3
            : null,
    };
  },
  driver: ({ place, width, table, edit, struck }, observe) => {
    const body = document.createElement('div');
    const before = '前'.repeat(width),
      after = '後'.repeat(width);
    const section = (name: string) => {
      const heading = document.createElement('h2');
      heading.textContent = name;
      body.append('\n', heading, '\n');
      const cell = table
        ? body.appendChild(document.createElement('table')).insertRow().insertCell()
        : body.appendChild(document.createElement('p'));
      const line = document.createElement('span');
      line.append('上限は');
      const amount = document.createElement(struck ? 'del' : 'b');
      amount.append('10', document.createElement('em'));
      const unit = amount.lastElementChild;
      if (unit) unit.textContent = '万円';
      line.append(amount);
      const left = document.createElement('del');
      left.textContent = before;
      cell.append(left, line, after);
      return line;
    };
    let result: unknown;
    try {
      const a = section('A');
      const b = place === '単独' ? null : section('B');
      const range = document.createRange();
      range.selectNodeContents(place === '後' && b ? b : a);
      const selected = passageIn(body, range);
      if (!selected) throw new Error('選択なし');
      const { quote } = selected;
      const part = (name: string, chosen: boolean) =>
        [name, '\n', before, chosen && edit === '値を変更' ? '上限は12万円' : price, after].join(
          '',
        );
      const text = [
        edit === '前に追記' ? '追記\n' : '',
        part('A', place !== '後'),
        b ? `\n${part('B', place === '後')}` : '',
      ].join('');
      result = {
        文: quote.exact,
        取消: quote.strikes,
        移動先: findQuote(text, quote, edit === 'そのまま'),
      };
    } catch (error) {
      result = { 例外: String(error) };
    }
    observe('選択と再表示', result);
  },
  check: (_, trace, expected) =>
    differs('選択と再表示', '引用元と金額', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '先の工区に飛ぶ',
      history: { enumerated: '本文・40・後・そのまま・有効' },
      law: '引用元と金額',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: { ...(o.value as object), 移動先: 42 } })),
    },
    {
      name: '別の条件の金額を強調する',
      history: { enumerated: '表・0・後・値を変更・有効' },
      law: '引用元と金額',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: { ...(o.value as object), 移動先: 2 } })),
    },
    {
      name: '取り消した価格が復活する',
      history: { enumerated: '表・32・先・そのまま・取消' },
      law: '引用元と金額',
      corrupt: (trace) => trace.map((o) => ({ ...o, value: { ...(o.value as object), 取消: [] } })),
    },
  ],
});

const old = { exact: '百円', prefix: 'A', suffix: '。' };
const locations = [
  { text: 'A百円。B百円。', expected: 1 },
  { text: 'B百円。A百円。', expected: 5 },
  { text: 'A百円。A百円。', expected: null },
  { text: 'B百円。B百円。A百円。', expected: 9 },
  { text: 'A千円。', expected: null },
  { text: 'B百円。', expected: null, same: false },
  { text: 'A百円？', expected: null, same: false },
  { text: 'A百円。B百円。', expected: null, same: false },
  { text: 'B百円。', expected: null, start: 1 },
  { text: 'A百円？', expected: null, start: 1 },
  { text: 'A千円。', expected: null, start: 1 },
];
oracleProperty({
  id: 'quote-context',
  owns: ['lib/body-quote.ts#findQuote'],
  law: {
    statement:
      '位置がなければ同じ版で前後が最もよく一致する一か所だけに移る。改訂後は別の条件や同点を選ばない。',
    authority: 'GitHub #352 Q01・Q02 と旧形式の引用',
    limits: '前後各一文字の引用。選択位置と文字が食い違う応答も含める。',
  },
  histories: locations,
  label: ({ text, same, start }) =>
    [text, same === false ? '改訂' : '同版', start ?? '位置なし'].join('・'),
  model: ({ expected }) => expected,
  driver: ({ text, same, start }, observe) => {
    let result: unknown;
    try {
      result = findQuote(text, { ...old, start }, same);
    } catch (error) {
      result = { 例外: String(error) };
    }
    observe('位置', result);
  },
  check: (_, trace, expected) => differs('位置', '条件の照合', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '先頭に決め打ち',
      history: { enumerated: 'A百円。A百円。・同版・位置なし' },
      law: '条件の照合',
      corrupt: (trace) => trace.map((o) => ({ ...o, value: 1 })),
    },
  ],
});

oracleProperty({
  id: 'quoted-strike',
  owns: ['lib/body-quote.ts#showQuote'],
  law: {
    statement: '版をまたいで金額に取消線が付いたり外れたりしたら、金額の文字が同じでも移動しない。',
    authority: 'GitHub #352 Q02・Q03、取消線の有無で金額の意味が変わる',
    limits: '旧形式では取消線が不明なので、文字と前後で判定する。描画とスクロール位置は含めない。',
  },
  histories: [true, false].flatMap((same) =>
    [true, false, undefined].flatMap((struck) =>
      ['有効', '取消', '別の値', '位置あり'].map((current) => ({ same, struck, current })),
    ),
  ),
  label: ({ same, struck, current }) =>
    [
      same ? '同版' : '改訂',
      struck === undefined ? '旧形式' : struck ? '取消' : '有効',
      current,
    ].join('・'),
  model: ({ same, struck, current }) =>
    current !== '別の値' &&
    (same || current !== '位置あり') &&
    (same || struck === undefined || current === (struck ? '取消' : '有効')),
  driver: ({ same, struck, current }, observe) => {
    const body = document.createElement('div');
    const amount = document.createElement(current === '取消' ? 'del' : 'b');
    amount.textContent = current === '別の値' ? '十円' : '百円';
    body.append('A', amount, '。');
    const rect = Range.prototype.getBoundingClientRect;
    let result: unknown;
    try {
      vi.stubGlobal('scrollBy', () => {});
      Range.prototype.getBoundingClientRect = () => new DOMRect();
      result = showQuote(
        body,
        {
          ...old,
          start: current === '位置あり' ? 1 : undefined,
          ...(struck === undefined ? {} : { strikes: struck ? [[0, 2] as [number, number]] : [] }),
        },
        same ? undefined : false,
      );
    } catch (error) {
      result = { 例外: String(error) };
    } finally {
      Range.prototype.getBoundingClientRect = rect;
      vi.unstubAllGlobals();
    }
    observe('移動', result);
  },
  check: (_, trace, expected) => differs('移動', '単価の有効性', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '取り消された価格に飛ぶ',
      history: { enumerated: '改訂・有効・取消' },
      law: '単価の有効性',
      corrupt: (trace) => trace.map((o) => ({ ...o, value: true })),
    },
  ],
});

oracleProperty({
  id: 'quoted-columns',
  owns: ['lib/body-quote.ts#quoteContext'],
  law: {
    statement:
      '表の一行の引用に、その節と選んだセルに対応する列の見出しだけを付ける。列や位置を決められなければ補わない。',
    authority: 'GitHub #352 Q04・Q05',
    limits: '3列2行の表。位置あり、同文で位置なし、部分選択、列の入れ替え、見出しの欠落を比較。',
  },
  histories: ['一行', '単価だけ', '途中', '重複', '誤った位置', '二行'].flatMap((part) =>
    [true, false].flatMap((reverse) =>
      [
        '正常',
        'なし',
        '列不足',
        '取り消し',
        '結合',
        '見出しなし',
        '本文のセル',
        '重複行',
        '節なし',
        '節を取り消し',
        '段落',
        '見出しの中',
        'セル内の改行',
      ].map((head) => ({ part, reverse, head })),
    ),
  ),
  label: ({ part, reverse, head }) => [part, reverse ? '逆' : '順', head].join('・'),
  model: ({ part, reverse, head }) => ({
    section:
      ['重複', '誤った位置'].includes(part) ||
      ['節なし', '節を取り消し', '見出しの中'].includes(head)
        ? ''
        : '一括',
    headers: !['正常', '節なし', '節を取り消し'].includes(head)
      ? []
      : part === '単価だけ'
        ? ['単価']
        : part === '一行'
          ? reverse
            ? ['案', '数量', '単価']
            : ['案', '単価', '数量']
          : [],
  }),
  driver: ({ part, reverse, head }, observe) => {
    const body = document.createElement('div');
    const values = reverse ? ['A', '45', '123'] : ['A', '123', '45'];
    const names = reverse ? ['案', '数量', '単価'] : ['案', '単価', '数量'];
    const row = `<tr><td>${values.join('</td>\n<td>')}</td></tr>`;
    const headers = names
      .slice(0, head === '列不足' ? 2 : 3)
      .map((x) =>
        head === '本文のセル'
          ? `<td>${x}</td>`
          : `<th>${head === '取り消し' ? `<del>${x}</del>` : head === '見出しなし' ? '' : x}</th>`,
      )
      .join('\n');
    const thead =
      head === 'なし'
        ? ''
        : `<thead><tr>${headers}</tr>${head === '重複行' ? '<tr></tr>' : ''}</thead>\n`;
    const section =
      head === '節なし'
        ? ''
        : head === '節を取り消し'
          ? '<h2><del>一括</del></h2>'
          : '<h2>一括</h2>';
    body.innerHTML = `${section}\n<table>${thead}<tbody>${row}\n${row}</tbody></table>`;
    if (head === '結合') body.querySelector('td')?.setAttribute('colspan', '2');
    if (head === '段落') body.innerHTML = '<h2>一括</h2><p>会議</p><p>会議</p>';
    if (head === 'セル内の改行') {
      for (const tr of body.querySelectorAll('tbody tr')) {
        const cell = tr.children[reverse ? 2 : 1];
        if (cell) cell.textContent = '1\n23';
      }
    }
    if (head === '見出しの中') body.innerHTML = '<h2>会議</h2><h3><strong>会議</strong></h3>';
    const [first, chosen] = body.querySelectorAll(head === '見出しの中' ? 'h2,h3' : 'tbody tr, p');
    if (!first || !chosen) throw new Error('引用元なし');
    const selection = document.createRange();
    selection.selectNodeContents(chosen);
    if (part === '単価だけ')
      selection.selectNodeContents(chosen.children[reverse ? 2 : 1] ?? chosen);
    if (part === '途中') selection.setEnd(chosen.children[2]?.firstChild ?? chosen, 1);
    if (part === '二行') selection.setStart(first, 0);
    const passage = passageIn(body, selection);
    if (!passage) throw new Error('選択なし');
    const { quote } = passage;
    if (part === '重複') {
      delete quote.start;
      quote.prefix = '';
      quote.suffix = '';
    }
    if (part === '誤った位置') quote.start = 1;
    let result: unknown;
    try {
      result = quoteContext(body, quote);
    } catch (error) {
      result = { 例外: String(error) };
    }
    observe('出典', result);
  },
  check: (_, trace, expected) => differs('出典', '節と列', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '単価と数量を逆にする',
      history: { enumerated: '一行・順・正常' },
      law: '節と列',
      corrupt: () => [
        { checkpoint: '出典', value: { section: '一括', headers: ['案', '数量', '単価'] } },
      ],
    },
  ],
});

const original = '<h2>東</h2><p>百円</p><h2>西</h2><p>百円</p>';
const withCode = `${original}<pre><code>x\n</code></pre>`;
const prices = [
  ['段落', '<p>百円</p>'],
  ['取消', '<p><del>百円</del></p>'],
  ['途中から取消', '<p>百<del>円</del></p>'],
  ['分割', '<p>百<em>円</em></p>'],
  ['表', '<table><tr><td>百円</td></tr></table>'],
  ['見出し', '<h3>百円</h3>'],
] as const;

const revisions = [
  ['コードの後に追記', `${withCode}<p>追記</p>`, withCode, '東\n百円\n西\n百円\nx\n'],
  ['コードで終わる同じ本文', withCode, withCode],
  ['コードの変更後に追記', `${withCode.replace('x', 'y')}<p>追記</p>`, withCode],
  ['末尾追記', `${original}<p>追記</p>`, original, '東\n百円\n西\n百円'],
  ['節を追記', `${original}<h2>北</h2><p>百円</p>`, original, '東\n百円\n西\n百円'],
  ['同じ本文', original],
  ['先頭に追加', `<p>追記</p>${original}`],
  ['見出しを段落に変更', `${original.replace('<h2>西</h2>', '<p>西</p>')}<p>追記</p>`],
  ['見出しを枠に変更', `${original.replace('<h2>西</h2>', '<div>西</div>')}<p>追記</p>`],
  ['前の節だけ改訂', `${original.replace('東', '南')}<p>追記</p>`],
  ['引用だけ改訂', `${original.replace('西</h2><p>百円', '西</h2><p>十円')}<p>追記</p>`],
  ['先の節だけ残る', '<h2>東</h2><p>百円</p>'],
  [
    '文字の区切りが変わる',
    `${original.replace('西</h2><p>百円', '西</h2><p><em>百</em>円')}<p>追記</p>`,
  ],
  ['取消', `${original.replace('西</h2><p>百円', '西</h2><p><del>百円</del>')}<p>追記</p>`],
  ['文の途中に追加', original.replace('東</h2>', '東</h2><p>別</p>')],
  ['同じ段落を延長', `${original.slice(0, -4)}です</p>`],
  [
    '取り消した見出しを段落に変更',
    '<h2>東</h2><p>百円</p><p><del>西</del></p><p>百円</p><p>追記</p>',
    original.replace('西', '<del>西</del>'),
  ],
  ['本文なし', ''],
  ...prices.flatMap(([before, old]) =>
    prices.map(
      ([after, current]) =>
        [
          `${before}→${after}`,
          `<p>東</p><p></p>${current}<p>追記</p>`,
          `<p>東</p><button>共有</button>${old}`,
          before === after ? '東\n百円' : null,
        ] as const,
    ),
  ),
] as const;

oracleProperty({
  id: 'quote-append',
  owns: ['lib/body-quote.ts#unchangedPrefix'],
  law: {
    statement: '旧版の本文と節、取消線を保ったまま末尾に段落を追加した場合だけ同じ位置を使える。',
    authority: 'GitHub #450',
    limits:
      '同文のある節の変更と、金額の区切り・取消線・表・見出しを組み替える追記。空の段落や操作ボタンは本文に含めない。',
  },
  histories: revisions,
  label: ([name]) => name,
  model: ([, , , expected]) => expected ?? null,
  driver: ([, html, previous = original], observe) => {
    try {
      const old = document.createElement('div');
      old.innerHTML = previous;
      const current = document.createElement('div');
      current.innerHTML = html;
      observe('改訂', unchangedPrefix(old, current));
    } catch (error) {
      observe('改訂', { 例外: String(error) });
    }
  },
  check: (_, trace, expected) => differs('改訂', '位置の再利用', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '取り消したまま追記したのに戻れない',
      history: { enumerated: '取消→取消' },
      law: '位置の再利用',
      corrupt: () => [{ checkpoint: '改訂', value: null }],
    },
    {
      name: '改訂前の位置を使う',
      history: { enumerated: '前の節だけ改訂' },
      law: '位置の再利用',
      corrupt: () => [{ checkpoint: '改訂', value: '東\n百円\n西\n百円' }],
    },
  ],
});
