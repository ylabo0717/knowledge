// @vitest-environment jsdom
import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { findPassage, passageIn } from './body-quote';
import { suggestedPassage, suggestionTarget } from './reader-suggestion';

/** 選ぶ文。本文には 1 か所だけ置く */
const TEXT = '直したい文';
const PLACES = {
  段落: `<p>前${TEXT}後</p>`,
  リストの項目: `<ul>\n<li>前${TEXT}後</li>\n</ul>`,
  引用の中の段落: `<blockquote>\n<p>前${TEXT}後</p>\n</blockquote>`,
  '改行のある段落の 1 行': `<p>上の行<br>\n前${TEXT}後<br>\n下の行</p>`,
  見出し: `<h2>前${TEXT}後</h2>`,
  表: `<table><tbody><tr><td>前${TEXT}後</td></tr></tbody></table>`,
  コード: `<pre><code>前${TEXT}後</code></pre>`,
  文の中のコード: `<p>前<code>${TEXT}</code>後</p>`,
  リンク: `<p>前<a href="/a">${TEXT}</a>後</p>`,
  太字: `<p>前<strong>${TEXT}</strong>後</p>`,
  太字をまたぐ: '<p>前直し<strong>たい</strong>文後</p>',
  '2 つの段落をまたぐ': '<p>前直し</p>\n<p>たい文後</p>',
  脚注: `<section data-footnotes><ol>\n<li>\n<p>前${TEXT}後</p>\n</li>\n</ol></section>`,
} as const;
type Place = keyof typeof PLACES;
/** 文字だけが並ぶ、1 つの段落か項目 */
const PLAIN: readonly Place[] = ['段落', 'リストの項目', '引用の中の段落', '改行のある段落の 1 行'];

/** 選ぶ段落の外にある本文。近いものから並べる */
const AROUND = {
  なし: { html: '', text: '' },
  短い段落: { html: '<p>隣</p>', text: '隣' },
  長い段落: { html: `<p>${'隣の長い段落。'.repeat(10)}</p>`, text: '隣の長い段落。'.repeat(10) },
} as const;
const EDGES = ['', '前', ' '] as const;
interface Given {
  place: Place;
  around: keyof typeof AROUND;
  /** 段落の中で、選んだ文の前後にある文字 */
  before: (typeof EDGES)[number];
  after: (typeof EDGES)[number];
}
const histories: Given[] = [
  ...(Object.keys(PLACES) as Place[]).map(
    (place): Given => ({ place, around: '短い段落', before: '前', after: '前' }),
  ),
  ...(Object.keys(AROUND) as Given['around'][]).flatMap((around) =>
    EDGES.flatMap((before) =>
      EDGES.map((after): Given => ({ place: '段落', around, before, after })),
    ),
  ),
];
/** 前後に送る文字の数 */
const CONTEXT = 32;
const model = ({ place, around, before, after }: Given) => {
  if (!PLAIN.includes(place)) return null;
  const line = place === '改行のある段落の 1 行';
  const outside = AROUND[around].text;
  const prefix = (outside && `${outside}\n`) + (line ? '上の行\n' : '') + before;
  const suffix = after + (line ? '\n下の行' : '') + (outside && `\n${outside}`);
  return {
    exact: TEXT,
    prefix: prefix.trim() === '' ? '' : prefix.slice(-CONTEXT),
    suffix: suffix.trim() === '' ? '' : suffix.slice(0, CONTEXT),
    repeated: false,
  };
};

function choose({ place, around, before, after }: Given) {
  const body = document.createElement('div');
  const { html } = AROUND[around];
  body.innerHTML = [html, PLACES[place].replace('前', before).replace('後', after), html]
    .filter((part) => part !== '')
    .join('\n');
  const nodes: Text[] = [];
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) nodes.push(walker.currentNode as Text);
  const from = nodes.find(({ data }) => data.includes('直し')) as Text;
  const to = nodes.find(({ data }) => data.includes('文') && !data.includes('。')) as Text;
  const range = document.createRange();
  range.setStart(from, from.data.indexOf('直し'));
  range.setEnd(to, to.data.indexOf('文') + 1);
  const passage = passageIn(body, range);
  return passage && suggestedPassage(passage);
}

oracleProperty({
  id: 'reader-suggestion-passage',
  owns: ['lib/reader-suggestion.ts#suggestedPassage'],
  law: {
    statement:
      '修正を提案できるのは、1 つの段落かリストの項目の、装飾やリンクのない 1 か所の文だけ。前後の文字は選んだ所のとおりに添え、本文の端まで空白しかなければ空にする。',
    authority:
      'knowledge の issue #207（読者が選んだ文の前後と対象を示す）と API の契約（prefix と suffix を空にするのは本文の先頭と末尾だけ）',
    limits:
      '本文の HTML は代表の形。本物の変換の結果で API が受け取ることは、E2E と verify-knowledge の手順で確かめる。',
  },
  histories,
  label: ({ place, around, before, after }) =>
    `${place}、隣は${around}、「${before}」と「${after}」の間`,
  model,
  driver: (given, observe) => {
    let chosen: unknown;
    try {
      chosen = choose(given);
    } catch (error) {
      chosen = String(error);
    }
    observe('選んだ文', chosen);
  },
  check: (_, trace, expected) => differs('選んだ文', '送る文', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '直せない所でも送る',
      history: { enumerated: '見出し、隣は短い段落、「前」と「前」の間' },
      law: '送る文',
      corrupt: () => [
        { checkpoint: '選んだ文', value: { exact: TEXT, prefix: '', suffix: '', repeated: false } },
      ],
    },
    {
      name: '本文の端の空白をそのまま送る',
      history: { enumerated: '段落、隣はなし、「 」と「 」の間' },
      law: '送る文',
      corrupt: () => [
        {
          checkpoint: '選んだ文',
          value: { exact: TEXT, prefix: ' ', suffix: ' ', repeated: false },
        },
      ],
    },
  ],
});

/** 公開し直された本文。選んだ文がどの段落（id）にあると見るか。決められなければ null。選ぶのは「変わらない」の a */
const REPUBLISHED = {
  変わらない: { html: '<p>前の段落。</p><p id="a">直したい文。</p><p>後の段落。</p>', at: 'a' },
  前を直した: { html: '<p>別の段落！</p><p id="a">直したい文。</p><p>後の段落。</p>', at: 'a' },
  後を直した: { html: '<p>前の段落。</p><p id="a">直したい文。</p><p>別の段落！</p>', at: 'a' },
  前も後も直した: { html: '<p>新しい。</p><p id="a">直したい文。</p><p>別の。</p>', at: 'a' },
  前後の段落を消した: { html: '<p id="a">直したい文。</p>', at: 'a' },
  別の文の初めにだけ残った: { html: '<p>新しい。</p><p id="b">直したい文が要る。</p>', at: null },
  別の文の終わりにだけ残った: { html: '<p>新しい。</p><p id="b">再直したい文。</p>', at: null },
  同じ文を離れた所に足した: {
    html: '<p id="b">直したい文！</p><p>前の段落。</p><p id="a">直したい文。</p><p>後の段落。</p>',
    at: 'a',
  },
  '前後の同じ文が 2 つになった': {
    html: '<p>前の段落。</p><p id="a">直したい文。</p><p>後の段落。</p><p>前の段落。</p><p id="b">直したい文。</p><p>後の段落。</p>',
    at: null,
  },
  文がなくなった: { html: '<p>前の段落。</p><p>直した文。</p><p>後の段落。</p>', at: null },
  太字が付いた: {
    html: '<p>前の段落。</p><p id="a">直し<b>たい</b>文。</p><p>後の段落。</p>',
    at: null,
  },
} as const;
type Republished = keyof typeof REPUBLISHED;
const YES_NO = [true, false] as const;

oracleProperty({
  id: 'reader-suggestion-moved',
  owns: ['lib/body-quote.ts#findPassage'],
  law: {
    statement:
      '本文が公開し直されたら、選んだ文がいまある 1 か所を、いまの前後の文字と一緒に返す。なくなったか、どこか決められないか、直せない形になっていたら null。',
    authority:
      'knowledge の issue #207（読んだ版と対象を示して送り、別の所を直さない）と API の契約（prefix と suffix は revision の版の本文の前後の文字）',
    limits: '選んだ文は 1 つの段落の中。文の一部が変わったものは追わない。',
  },
  histories: (Object.keys(REPUBLISHED) as Republished[]).flatMap((change) =>
    YES_NO.map((repeated) => ({ change, repeated })),
  ),
  label: ({ change, repeated }) =>
    `${change}、選んだ本文に同じ文が${repeated ? 'ほかにもあった' : 'ほかになかった'}`,
  model: ({ change, repeated }) => {
    // 前後とも変わった所は、選んだほうが消えて残った別の所かもしれない
    const at =
      repeated && ['前も後も直した', '前後の段落を消した'].includes(change)
        ? null
        : REPUBLISHED[change].at;
    return at && { 段落: at, いまの版から選んだときと同じ: true };
  },
  driver: ({ change, repeated }, observe) => {
    const pick = (body: Element, id: string) => {
      const node = body.querySelector(`#${id}`)?.firstChild as Text;
      const range = document.createRange();
      range.setStart(node, 0);
      range.setEnd(node, TEXT.length);
      const passage = passageIn(body, range);
      return passage && suggestedPassage(passage);
    };
    const bodyOf = (name: Republished) => {
      const body = document.createElement('div');
      body.innerHTML = REPUBLISHED[name].html;
      return body;
    };
    const chosen = pick(bodyOf('変わらない'), 'a');
    const now = bodyOf(change);
    let found: ReturnType<typeof findPassage>;
    try {
      found = chosen && findPassage(now, { ...chosen, repeated });
    } catch (error) {
      observe('付け替えた文', String(error));
      return;
    }
    const passage = found && suggestedPassage(found);
    const id = found?.ranges[0]?.startContainer.parentElement?.id;
    observe(
      '付け替えた文',
      passage && {
        段落: id,
        いまの版から選んだときと同じ:
          id !== undefined && JSON.stringify(passage) === JSON.stringify(pick(now, id)),
      },
    );
  },
  check: (_, trace, expected) =>
    differs('付け替えた文', '付け替える所', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '前の版の前後の文字のまま送る',
      history: { enumerated: '前を直した、選んだ本文に同じ文がほかになかった' },
      law: '付け替える所',
      corrupt: () => [
        { checkpoint: '付け替えた文', value: { 段落: 'a', いまの版から選んだときと同じ: false } },
      ],
    },
  ],
});

const READING = YES_NO.flatMap((loggedIn) =>
  YES_NO.flatMap((manage) =>
    YES_NO.flatMap((like) =>
      (['public', 'restricted', 'private'] as const).map((visibility) => ({
        loggedIn,
        manage,
        like,
        visibility,
      })),
    ),
  ),
);

oracleProperty({
  id: 'reader-suggestion-target',
  owns: ['lib/reader-suggestion.ts#suggestionTarget'],
  law: {
    statement:
      '「修正を提案」を出すのは、ログインしていて、自分のノートではなく、管理者としてだけ読んでいるのでもない、非公開でないノートだけ。送り先はそのノートで、読んでいる人の ID を添える。',
    authority:
      'knowledge の issue #207（公開後のノートに読者が提案する）と、API が自分のノートと、管理者としてだけ読めるノートへの提案を断ること',
    limits: '共同編集者は、ほかの読者と同じに扱う。',
  },
  histories: READING,
  label: ({ loggedIn, manage, like, visibility }) =>
    `${loggedIn ? 'ログイン中' : 'ログインなし'}、${manage ? '自分の' : 'ほかの人の'} ${visibility}、${like ? '自分の権限で読む' : '管理者として読む'}`,
  model: (given) => {
    const hidden = [
      !given.loggedIn,
      given.manage,
      !given.like,
      given.visibility === 'private',
    ].includes(true);
    return hidden ? null : { noteId: 'n-1', writer: 'u-1' };
  },
  driver: ({ loggedIn, manage, like, visibility }, observe) => {
    const permissions = { manage, like } as Parameters<typeof suggestionTarget>[0]['permissions'];
    observe(
      '送り先',
      suggestionTarget({ id: 'n-1', permissions, visibility }, loggedIn ? { id: 'u-1' } : null),
    );
  },
  check: (_, trace, expected) => differs('送り先', '出す相手', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '管理者としてだけ読んでいる人にも出す',
      history: { enumerated: 'ログイン中、ほかの人の restricted、管理者として読む' },
      law: '出す相手',
      corrupt: () => [{ checkpoint: '送り先', value: { noteId: 'n-1', writer: 'u-1' } }],
    },
  ],
});
