// @vitest-environment jsdom
import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { vi } from 'vitest';
import { findQuote, passageIn, showQuote } from './body-quote';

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
      '二つの工区または単独の工区で、金額の範囲に一つの取消線。新しい版では元の文が複数あった場合も移動を控える。',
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
      ['有効', '取消', '別の値'].map((current) => ({ same, struck, current })),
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
