import { differs, oracleProperty, pass } from '@tanstack/oracles';
import {
  locate,
  type ParsedBody,
  replacesTextOnly,
  type ShownPart,
  SUGGESTION_PARAGRAPH_MAX_LENGTH,
  type TextBlock,
  targetOf,
  targetOfRead,
  withReplacement,
} from './suggestion.js';

/**
 * 本文の塊の並び。見出しは「# 」、コードは「```」で始まり、ほかは段落。塊は空行で区切る。
 * 段落の中は、* で囲んだ装飾と、#番号だけを記法とする（本物の Markdown の読み方は packages/markdown と packages/adapters の検査で確かめる）
 */
type Doc = readonly string[];
const bodyOf = (doc: Doc) => doc.join('\n\n');
const isHeading = (chunk: string) => chunk.startsWith('# ');
const isCode = (chunk: string) => chunk.startsWith('```');
const MARKS = /\*[^*]+\*|#\d+|\n/g;

/** 本文を塊に分けて読む */
function parsed(body: string): ParsedBody {
  const blocks: TextBlock[] = [];
  const shown: ShownPart[] = [];
  let heading: string | null = null;
  let start = 0;
  for (const chunk of body.split('\n\n')) {
    const end = start + chunk.length;
    if (isHeading(chunk) || isCode(chunk)) shown.push(chunk.slice(isCode(chunk) ? 4 : 2));
    if (isHeading(chunk)) heading = chunk.slice(2);
    else if (chunk !== '' && !isCode(chunk)) {
      const plain: { start: number; end: number }[] = [];
      let from = start;
      const add = (to: number) => {
        if (from < to) plain.push({ start: from, end: to });
        if (from < to) shown.push({ start: from, end: to });
      };
      for (const m of chunk.matchAll(MARKS)) {
        add(start + m.index);
        from = start + m.index + m[0].length;
        if (m[0] !== '\n') shown.push(m[0].startsWith('#') ? null : m[0].slice(1, -1));
      }
      add(end);
      blocks.push({ heading, range: { start, end }, plain });
    }
    start = end + 2;
  }
  return { body, blocks, shown };
}

/** 段落と、そのすぐ上の見出し */
function paragraphsOf(doc: Doc) {
  let heading: string | null = null;
  return doc.flatMap((text, index) => {
    if (isHeading(text)) heading = text.slice(2);
    return isHeading(text) || isCode(text) ? [] : [{ heading, text, index }];
  });
}

/** text の中の part の始まり。重なったものも数える */
const startsIn = (text: string, part: string) =>
  [...text].flatMap((_, i) => (text.startsWith(part, i) ? [i] : []));

const CHUNKS = ['# A', '# B', 'ああい', 'い*う*', '```\nい'];
const lists = (length: number): string[][] =>
  length === 0
    ? [[]]
    : [[], ...lists(length - 1).flatMap((l) => CHUNKS.map((chunk) => [...l, chunk]))];
const docs = [...new Map(lists(3).map((doc) => [bodyOf(doc), doc])).values()];
/** 書き換えたあとの本文。見出し・段落が増え、減り、並びが変わり、コードになる */
const laterDocs = docs.filter((doc) => doc.includes('い*う*') || doc.length < 2);

oracleProperty({
  id: 'suggestion-target',
  owns: [
    'src/domain/suggestion.ts#targetOf',
    'src/domain/suggestion.ts#locate',
    'src/domain/suggestion.ts#withReplacement',
  ],
  law: {
    statement:
      '修正提案は、節の段落に 1 か所だけある文のうち、文字のまま画面に出るものだけを預かる。本文がどう変わっても、見出しも原文も同じ段落がちょうど 1 つあるときだけ、その段落のその文だけを替える。段落が変わったか、2 つ以上あれば、何も替えずに断る。',
    authority: 'issue #207（別の箇所を推測して書き換えない）',
    limits:
      '預かるときの本文は、5 種類の塊を 3 つまで並べたもの。書き換えたあとの本文は、2 つまでの本文にだけ、3 つまでのものをすべて組み合わせる。',
  },
  histories: docs.flatMap((before) =>
    ['い', 'あ', 'う', 'え'].flatMap((original) =>
      before.length < 3 && paragraphsOf(before).some(({ text }) => text.includes(original))
        ? laterDocs.map((after) => ({ before, original, after }))
        : [{ before, original, after: before }],
    ),
  ),
  label: ({ before, original, after }) =>
    `${JSON.stringify(before)} の ${original} → ${JSON.stringify(after)}`,
  model: ({ before, original, after }) => {
    const places = paragraphsOf(before).flatMap((p) =>
      startsIn(p.text, original).map((start) => ({ ...p, start })),
    );
    const [place, another] = places;
    if (place === undefined) {
      return before.some((chunk) => chunk.includes(original))
        ? 'original_not_plain'
        : 'text_not_found';
    }
    if (another !== undefined) return 'text_not_unique';
    if (original === 'う') return 'original_not_plain';
    const same = paragraphsOf(after).filter(
      ({ heading, text }) => heading === place.heading && text === place.text,
    );
    if (same.length !== 1) return same.length === 0 ? 'changed' : 'ambiguous';
    return bodyOf(
      after.map((chunk, i) => (i === same[0]?.index ? chunk.replace(original, '替えた') : chunk)),
    );
  },
  driver: ({ before, original, after }, observe) => {
    try {
      const old = parsed(bodyOf(before));
      const place = targetOf(old, { start: 0, end: old.body.length }, original);
      if (typeof place === 'string') return observe('結果', place);
      const { target } = place;
      const now = parsed(bodyOf(after));
      const at = locate(now, { target, original });
      observe(
        '結果',
        typeof at === 'string'
          ? at
          : withReplacement(now.body, at, { original, replacement: '替えた' }),
      );
    } catch (error) {
      observe('結果', String(error));
    }
  },
  check: (_, trace, expected) =>
    differs('結果', '確かめた 1 か所だけ', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '同じ段落が 2 つあるのに、最初のものを替える',
      history: { enumerated: '["い*う*"] の い → ["い*う*","い*う*"]' },
      law: '確かめた 1 か所だけ',
      corrupt: () => [{ checkpoint: '結果', value: '替えた*う*\n\nい*う*' }],
    },
  ],
});

/** 節を指して探す本文。後ろの 2 つの節は、見出しも段落も同じ */
const sections = ['# A', 'ああい', '# B', 'い*う*', '# B', 'い*う*', '# C', 'いえ'];
oracleProperty({
  id: 'suggestion-section',
  owns: ['src/domain/suggestion.ts#targetOf'],
  law: {
    statement:
      '節を指せば、その節の中の段落だけから直す文を探し、いまの位置も返す。見出しも原文も同じ段落が節の外にもあって、あとで見分けられないものは預からない。',
    authority: 'issue #207、下書きの一部を直す操作（draft-edit）の節の決まり',
    limits: '4 つの節のある本文 1 つ。',
  },
  histories: sections.flatMap((_, from) =>
    sections
      .slice(from)
      .flatMap((_, n) =>
        ['い', 'う', 'え'].map((original) => ({ from, to: from + n + 1, original })),
      ),
  ),
  label: ({ from, to, original }) => `${from}〜${to} の ${original}`,
  model: ({ from, to, original }) => {
    const inside = sections.flatMap((chunk, i) =>
      i >= from && i < to && chunk.includes(original) ? [i] : [],
    );
    const [index, another] = inside;
    if (index === undefined) return 'text_not_found';
    if (another !== undefined) return 'text_not_unique';
    if (sections[index] === 'い*う*') return 'text_not_unique';
    const chunk = sections[index] ?? '';
    return bodyOf([...sections.slice(0, index), '']).length + chunk.indexOf(original);
  },
  driver: ({ from, to, original }, observe) => {
    const startOf = (index: number) => bodyOf([...sections.slice(0, index), '']).length;
    const section = { start: startOf(from), end: startOf(to) };
    const place = targetOf(parsed(bodyOf(sections)), section, original);
    observe('位置', typeof place === 'object' ? place.at : place);
  },
  check: (_, trace, expected) => differs('位置', '節の中だけ', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '見分けられない段落を預かる',
      history: { enumerated: '3〜4 の い' },
      law: '節の中だけ',
      corrupt: () => [{ checkpoint: '位置', value: 15 }],
    },
  ],
});

/** 選んだ範囲で探す本文。見出しと最後の段落は、同じ字を持つ */
const scoped = bodyOf(['いい', '# あ', 'あいい*う*あ', '```\nう', 'あ']);
oracleProperty({
  id: 'suggestion-scope',
  owns: ['src/domain/suggestion.ts#targetOf'],
  law: {
    statement:
      '段落の途中から途中までの範囲でも、範囲にすっかり入っている文だけを探す。範囲の外の同じ文と、範囲の端で切れた文は、あっても数えず、指しもしない。',
    authority: 'issue #503（選んだ範囲の外を直さない）',
    limits: '3 つの段落と見出しとコードのある本文 1 つの、すべての範囲。',
  },
  histories: [...scoped].flatMap((_, start) =>
    [...scoped.slice(start), ''].flatMap((_, length) =>
      ['い', 'いい', 'う', 'あ'].map((original) => ({ start, end: start + length, original })),
    ),
  ),
  label: ({ start, end, original }) => `${start}〜${end} の ${original}`,
  model: ({ start, end, original }) => {
    const inside = startsIn(scoped, original).filter(
      (at) => start <= at && at + original.length <= end,
    );
    const blocks = parsed(scoped).blocks;
    const places = inside.filter((at) =>
      blocks.some(({ range }) => range.start <= at && at < range.end),
    );
    const [at, another] = places;
    if (another !== undefined) return 'text_not_unique';
    if (at === undefined) return inside.length > 0 ? 'original_not_plain' : 'text_not_found';
    return original === 'う' ? 'original_not_plain' : at;
  },
  driver: ({ original, ...scope }, observe) => {
    const place = targetOf(parsed(scoped), scope, original);
    observe('位置', typeof place === 'object' ? place.at : place);
  },
  check: (_, trace, expected) => differs('位置', '範囲の中だけ', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '範囲の外の文を直す',
      history: { enumerated: '1〜2 の いい' },
      law: '範囲の中だけ',
      corrupt: () => [{ checkpoint: '位置', value: 0 }],
    },
  ],
});

oracleProperty({
  id: 'suggestion-paragraph-length',
  owns: ['src/domain/suggestion.ts#targetOf', 'src/domain/suggestion.ts#targetOfRead'],
  law: {
    statement: '直せるのは 10,000 文字までの段落で、ほかの段落の長さは問わない。',
    authority: '1 つのノートの案をまとめて読む一覧が、メモリーを使い切らないため',
    limits: '上限の前後の長さだけ。',
  },
  histories: [-1, 0, 1].flatMap((over) =>
    ['直す段落', 'ほかの段落'].flatMap((which) =>
      ['トークン', '読者'].map((sender) => ({
        length: SUGGESTION_PARAGRAPH_MAX_LENGTH + over,
        which,
        sender,
      })),
    ),
  ),
  label: ({ length, which, sender }) => `${which}が ${length} 文字で、${sender}が出す`,
  model: ({ length, which }) =>
    which === 'ほかの段落' ? length + 2 : length > 10_000 ? 'paragraph_too_long' : 0,
  driver: ({ length, which, sender }, observe) => {
    const body =
      which === '直す段落' ? `い${'あ'.repeat(length - 1)}` : `${'あ'.repeat(length)}\n\nい`;
    const at = body.indexOf('い');
    const around = { prefix: body.slice(Math.max(0, at - 32), at), suffix: body.slice(at + 1, 33) };
    const place =
      sender === '読者'
        ? targetOfRead(parsed(body), { exact: 'い', ...around })
        : targetOf(parsed(body), { start: 0, end: body.length }, 'い');
    observe('位置', typeof place === 'object' ? place.at : place);
  },
  check: (_, trace, expected) =>
    differs('位置', '長すぎる段落は断る', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '長すぎる段落を預かる',
      history: { enumerated: '直す段落が 10001 文字で、読者が出す' },
      law: '長すぎる段落は断る',
      corrupt: () => [{ checkpoint: '位置', value: 0 }],
    },
  ],
});

/** 画面に出るもの。塊ごとの、文字と、文字でないもの（見出し・コード・装飾・番号・改行）の並び */
const shown = (doc: Doc) =>
  bodyOf(doc)
    .split('\n\n')
    .map((chunk) =>
      isHeading(chunk) || isCode(chunk)
        ? [{ mark: true, text: chunk }]
        : chunk
            .split(/(\*[^*]+\*|#\d+|\n)/)
            .map((text, i) => ({ mark: i % 2 === 1, text }))
            .filter(({ text }) => text !== ''),
    );
const FILE = '/files/01890000-0000-7000-8000-000000000001/a.pdf';
/** 「あ」が替える文。前後と、ほかの段落に、つながると記法になる文字を置く */
const PARAGRAPHS = [
  'あ',
  '前あ後',
  '前*あ 後',
  '*装*あ*飾*',
  '前#あ',
  '前#1あ',
  `${FILE}あ`,
  'い\nあ\nう',
];
const REPLACEMENTS = [
  'ん',
  'ん ん',
  '',
  '*ん*',
  '*',
  '1',
  '#2',
  '# ん',
  '```',
  'ん\n\nん',
  '\n',
  FILE,
];
oracleProperty({
  id: 'suggestion-replacement',
  owns: ['src/domain/suggestion.ts#replacesTextOnly', 'src/domain/attachment.ts#newAttachmentIds'],
  law: {
    statement:
      '入れる文は、文字のまま画面に出て、ほかの段落・見出し・装飾・番号を増やしも減らしも変えもせず、新しいファイルを本文に足さないときだけ認める。',
    authority: 'issue #207（1 か所だけを替える。入れた人のファイルを知らないうちに読ませない）',
    limits: '8 種類の段落と 12 種類の文。',
  },
  histories: PARAGRAPHS.flatMap((paragraph) =>
    REPLACEMENTS.flatMap((replacement) =>
      [['段落'], ['# A', '段落', 'ほか*装*', '# B', 'ほか']].map((around) => ({
        doc: around.map((chunk) => (chunk === '段落' ? paragraph : chunk)),
        replacement,
      })),
    ),
  ),
  label: ({ doc, replacement }) => `${JSON.stringify(doc)} あ → ${JSON.stringify(replacement)}`,
  model: ({ doc, replacement }) => {
    if (replacement === FILE && !bodyOf(doc).includes(FILE)) return false;
    const after = shown(doc.map((chunk) => chunk.replace('あ', replacement)));
    const replaced = shown(doc).map((parts) =>
      parts.map(({ mark, text }) => ({ mark, text: text.replace('あ', replacement) })),
    );
    return JSON.stringify(after) === JSON.stringify(replaced);
  },
  driver: ({ doc, replacement }, observe) => {
    const before = parsed(bodyOf(doc));
    const start = before.body.indexOf('あ');
    const change = { original: 'あ', replacement };
    observe(
      '認める',
      replacesTextOnly(before, parsed(withReplacement(before.body, start, change)), start, change),
    );
  },
  check: (_, trace, expected) =>
    differs('認める', '文字だけを替える', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '#番号 になる文を認める',
      history: { enumerated: '["前#あ"] あ → "1"' },
      law: '文字だけを替える',
      corrupt: () => [{ checkpoint: '認める', value: true }],
    },
  ],
});

/* ---------- 読者が選んだ文 ---------- */

/** 画面に出る 1 字と、原文でのその字の位置。行の切れ目と、番号の所に出る字の位置は null */
type Shown = { char: string; at: number | null }[];

/** 塊ごとに、記法の字（見出しの「# 」、装飾の「*」、コードの「```」の行）を除いた字を、改行でつないだもの。「#1」の所には「い」が出る */
function shownOf(doc: Doc): Shown {
  let start = 0;
  return doc.flatMap((chunk, index) => {
    const from = isHeading(chunk) ? 2 : isCode(chunk) ? 4 : 0;
    const shown: Shown = index === 0 ? [] : [{ char: '\n', at: null }];
    for (let i = from; i < chunk.length; i++) {
      const char = chunk[i] ?? '';
      if (char === '#') shown.push({ char: 'い', at: null });
      else if (char !== '*' && chunk[i - 1] !== '#') shown.push({ char, at: start + i });
    }
    start += chunk.length + 2;
    return shown;
  });
}

/** 本文の at の字がある塊 */
const indexOf = (doc: Doc, at: number) =>
  doc.findIndex((_, i) => at < bodyOf(doc.slice(0, i + 1)).length);

const textOf = (shown: Shown) => shown.map(({ char }) => char).join('');

const BLANKS = ['', ' ', '\n'];
const AROUND = [...BLANKS, 'い', 'い\n い'];
oracleProperty({
  id: 'suggestion-read-blank',
  owns: ['src/domain/suggestion.ts#targetOfRead', 'src/domain/suggestion.ts#placesOf'],
  law: {
    statement:
      '空か空白だけの文は、直す所がないので断る。前後が空なのは本文の先頭か末尾のときだけで、空白だけの前後では見分けられないので断る。文の中の空白が原文と違えば、替える文にならないので断る。',
    authority: 'issue #207（どれか分からなければ、推測せずに断る）',
    limits: '「い」を 3 つまで並べた 1 つの段落と、空白を挟んだ 2 字。',
  },
  histories: [
    ...['い', 'いい', 'いいい'].flatMap((body) =>
      [...BLANKS, 'い'].flatMap((exact) =>
        AROUND.flatMap((prefix) => AROUND.map((suffix) => ({ body, exact, prefix, suffix }))),
      ),
    ),
    ...['い う', 'いう', 'い  う'].map((exact) => ({
      body: 'い う',
      exact,
      prefix: '',
      suffix: '',
    })),
  ],
  label: (input) => JSON.stringify(Object.values(input)),
  model: ({ body, exact, prefix, suffix }) => {
    if (exact !== 'い') return exact === body ? 0 : 'original_not_plain';
    const [before, after] = [prefix, suffix].map((text) => text.split('い').length - 1);
    if ((prefix !== '' && before === 0) || (suffix !== '' && after === 0)) return 'text_not_unique';
    const reads = (length: number, text: string, count = 0) =>
      text === '' ? length === 0 : length >= count;
    const places = [...body].flatMap((_, at) =>
      reads(at, prefix, before) && reads(body.length - at - 1, suffix, after) ? [at] : [],
    );
    return places.length > 1 ? 'text_not_unique' : (places[0] ?? 'original_not_plain');
  },
  driver: ({ body, ...read }, observe) => {
    const place = targetOfRead(parsed(body), read);
    observe('指す所', typeof place === 'object' ? place.at : place);
  },
  check: (_, trace, expected) =>
    differs('指す所', '空白だけでは決めない', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '空の文を先頭の文とみなす',
      history: { enumerated: '["い","","",""]' },
      law: '空白だけでは決めない',
      corrupt: () => [{ checkpoint: '指す所', value: 0 }],
    },
  ],
});

interface Reading {
  doc: Doc;
  from: number;
  length: number;
  context: number;
}
const READ_CHUNKS = [
  '# い',
  '# あい',
  'い',
  'い う',
  'ああい',
  'い*う*',
  'あ*い*い',
  'い#1い',
  '#1い#1',
  '```\nい',
];
const readDocs = READ_CHUNKS.flatMap((a) => [
  [a],
  ...READ_CHUNKS.flatMap((b) => [[a, b], ...READ_CHUNKS.map((c) => [a, b, c])]),
]).filter((doc) => doc.filter((chunk) => chunk.includes('#1')).length < 2);
const readings = readDocs.flatMap((doc) => {
  const shown = shownOf(doc);
  return [1, 2].flatMap((length) =>
    shown.flatMap((_, from): Reading[] => {
      const part = shown.slice(from, from + length);
      if (part.length < length || /\s/.test(textOf(part))) return [];
      // 番号の隣は、前後が短いと、番号の所に出た字と見分けられない
      const contexts = bodyOf(doc).includes('#1') ? [32] : [32, 2, 1];
      return contexts.map((context) => ({ doc, from, length, context }));
    }),
  );
});

oracleProperty({
  id: 'suggestion-read-text',
  owns: [
    'src/domain/suggestion.ts#targetOfRead',
    'src/domain/suggestion.ts#surroundedBy',
    'src/domain/suggestion.ts#placesOf',
    'src/domain/suggestion.ts#nthLetter',
    'src/domain/suggestion.ts#confirmed',
  ],
  law: {
    statement:
      '読者が画面で選んだ文は、選んだ所そのものだけを指す。文字のまま画面に出ない所か、ほかの同じ文と見分けられなければ、推測せずに断る。文字のまま出ている文は、前後 32 字まで同じ所も、見出しと原文が同じ段落もほかになければ、必ず預かる（番号のある本文を除く）。',
    authority: 'issue #207（引用を画面で強調する処理を、そのまま置換先の決定に使わない）',
    limits:
      '本文は 10 種類の塊を 3 つまで並べたもので、選ぶのは 2 字まで。前後の字は 32 字・2 字・1 字の 3 通り（番号のある本文は 32 字だけで、番号のある塊は 1 つまで）。画面に出る文字の読み取りは packages/markdown の検査で、合わせた動きは packages/adapters の例で確かめる。',
  },
  histories: readings,
  label: ({ doc, from, length, context }) =>
    `${JSON.stringify(bodyOf(doc))} の ${from} から ${length} 字（前後 ${context} 字）`,
  model: ({ doc, from, length, context }) => {
    const shown = shownOf(doc);
    const text = textOf(shown);
    const part = shown.slice(from, from + length);
    const start = part[0]?.at ?? -1;
    const body = bodyOf(doc);
    const plain = parsed(body).blocks.some((block) =>
      block.plain.some((range) => range.start <= start && start + length <= range.end),
    );
    const contiguous = part.every(({ at }, i) => at === start + i);
    const around = (at: number) =>
      JSON.stringify([
        text.slice(Math.max(0, at - 32), at).replace(/\s/g, ''),
        text.slice(at + length, at + length + 32).replace(/\s/g, ''),
      ]);
    const same = startsIn(text, text.slice(from, from + length)).filter(
      (other) => around(other) === around(from),
    );
    // 番号の所に何が出るかは原文から分からないので、番号のある本文では断ってもよい
    const paragraph = paragraphsOf(doc).filter(({ text, heading, index }) => {
      const own = paragraphsOf(doc).find((p) => p.index === indexOf(doc, start));
      return index === own?.index || (text === own?.text && heading === own?.heading);
    });
    const told =
      context === 32 && same.length === 1 && paragraph.length === 1 && !body.includes('#1');
    return { at: start, pointable: plain && contiguous, told };
  },
  driver: ({ doc, from, length, context }, observe) => {
    const text = textOf(shownOf(doc));
    try {
      const place = targetOfRead(parsed(bodyOf(doc)), {
        exact: text.slice(from, from + length),
        prefix: text.slice(Math.max(0, from - context), from),
        suffix: text.slice(from + length, from + length + context),
      });
      observe('指す所', typeof place === 'string' ? place : place.at);
    } catch (error) {
      observe('指す所', String(error));
    }
  },
  check: (_, trace, { at, pointable, told }) => {
    const law = '選んだ所だけを指す';
    const actual = trace[0]?.value;
    // 預かるべき所か、見分けられなければ断ってよい所かで、答えを 1 つに決める
    const refused = actual === 'original_not_plain' || actual === 'text_not_unique';
    const expected = pointable && (told || !refused) ? at : refused ? actual : '断る';
    return differs('指す所', law, actual, expected) ?? pass;
  },
  calibrations: [
    {
      name: '同じ文の先頭を選ぶ',
      history: { enumerated: '"い\\n\\nい" の 2 から 1 字（前後 1 字）' },
      law: '選んだ所だけを指す',
      corrupt: () => [{ checkpoint: '指す所', value: 0 }],
    },
  ],
});
