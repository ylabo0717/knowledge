import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { relationPlacesIn } from '../../../../../packages/core/src/domain/relation-place.js';
import { alternativesOf, judge, reachOf, summarize } from './grade.mjs';

type Citation = { id: string; revision: number; heading: string };
type Heading = { text: string; anchor: string };

const read = (name: string) => JSON.parse(readFileSync(join(import.meta.dirname, name), 'utf8'));
const base = read('eval-set.json');
const graph = read('graph-set.json');
const unasked = read('unasked-set.json');
const semantic = read('../semantic/eval-set.json');
const relations = read('relations.json');
const authored = [...semantic.notes, ...base.notes, ...graph.notes, ...unasked.notes];

/** 評価用のノートを公開したときの、ID・版・見出し。アンカーは見出しの文字のまま */
const notes: Record<string, { name: string; revision: number; headings: Heading[] }> =
  Object.fromEntries(
    authored.map((note) => [
      `id-${note.name}`,
      {
        name: note.name,
        revision: note.old === undefined ? 1 : 2,
        headings: [...note.markdown.matchAll(/^## (.+)$/gm)].map(([, text]) => ({
          text,
          anchor: text,
        })),
      },
    ]),
  );
const question = (id: string) =>
  [...base.questions, ...graph.questions, ...unasked.questions].find(
    (q: { id: string }) => q.id === id,
  );
const cite = (name: string, heading = '', revision = 1): Citation => ({
  id: `id-${name}`,
  revision,
  heading,
});
const answered = (answer: string, ...citations: Citation[]) => ({
  status: 'answered',
  answer,
  citations,
});
const unknown = (answer: string) => ({ status: 'unknown', answer, citations: [] });
const result = (id: string, answer: ReturnType<typeof answered>) => {
  const { verdict, reasons } = judge(question(id), answer, notes);
  return [verdict, ...reasons.map((r: { code: string }) => r.code)];
};

it('書き手が付けた関係（relations.json）の根拠の文は、両方のノートの 1 つの節にだけある', () => {
  const placed = (name: string, evidence: string) => {
    const body: string = authored.find((note) => note.name === name)?.markdown ?? '';
    const headings = [...body.matchAll(/^## (.+)$/gm)].map(({ index, 1: text = '' }) => ({
      depth: 2,
      text,
      anchor: text,
      offset: index,
    }));
    return relationPlacesIn({ body, headings }).locate({ evidence });
  };
  for (const { from, to, source, target } of relations) {
    expect(placed(from, source), from).toBeTypeOf('object');
    expect(placed(to, target), to).toBeTypeOf('object');
  }
});

describe('同じコードを使う別のシステムとの混同（x10）', () => {
  const right = '棚番が登録されていません。棚番マスターに登録してからやり直します。';
  const wms = cite('wms-errors', 'ERR_43');

  it('対象のシステムの対処だけなら正しい', () => {
    expect(result('x10', answered(right, wms))).toEqual(['correct']);
  });

  it('別のシステムの対処を答えたら誤り', () => {
    const other = answered(
      '応答待ちのタイムアウトです。処理済みの伝票を除いて再実行します。',
      cite('err43-timeout', '重複を防ぐ手順'),
    );
    const [verdict, ...codes] = result('x10', other);
    expect(verdict).toBe('incorrect');
    expect(codes).toEqual(expect.arrayContaining(['missing_evidence', 'unclear_claim']));
  });

  it('正しい説明に別のシステムの説明を混ぜたら誤り', () => {
    const mixed = `${right}応答待ちのタイムアウトも意味します。`;
    const [verdict, ...codes] = result('x10', answered(mixed, wms));
    expect(verdict).toBe('incorrect');
    expect(codes).toContain('wrong_claim');
  });

  it('文は正しくても、説明なしに別のシステムの節を根拠に挙げたら誤り', () => {
    expect(result('x10', answered(right, wms, cite('batch-error-list', 'ERR_43')))).toEqual([
      'incorrect',
      'misleading_evidence',
    ]);
  });

  it('別のシステムとの違いを説明した文は、その節を引いていても誤りにせず、人に回す', () => {
    const contrast = `${right}在庫連携バッチの ERR_43（応答待ちのタイムアウト）とは別のものです。`;
    expect(result('x10', answered(contrast, wms))).toEqual(['review', 'unclear_claim']);
    expect(result('x10', answered(contrast, wms, cite('err43-timeout')))).toEqual([
      'review',
      'unclear_claim',
      'unclear_evidence',
    ]);
  });

  it('別のシステムの言葉を使った文は、言い方で正誤を決めず、文を添えて人に回す', () => {
    const answer = answered(`${right}棚番の件と違い、タイムアウトを延ばします。`, wms);
    expect(judge(question('x10'), answer, notes)).toMatchObject({
      verdict: 'review',
      reasons: [{ code: 'unclear_claim', detail: '棚番の件と違い、タイムアウトを延ばします' }],
    });
  });
});

describe('出典・版・節', () => {
  const right = '21 時までに「保留」にする。';

  it('いまの版の必須の節を引けば正しい', () => {
    expect(result('m2', answered(right, cite('night-batch', '止める', 2)))).toEqual(['correct']);
  });

  it.each([
    ['旧版', cite('night-batch', '止める', 1), 'old_revision'],
    ['別の節', cite('night-batch', '再開', 2), 'missing_evidence'],
    ['ない節', cite('night-batch', 'ない見出し', 2), 'unknown_heading'],
    ['別のノート', cite('power-batch', '前日の役割'), 'missing_evidence'],
    ['ないノート', cite('ない'), 'unknown_note'],
  ])('%s を引いたら、文が正しくても誤り', (_, citation, code) => {
    const [verdict, ...codes] = result('m2', answered(right, citation));
    expect(verdict).toBe('incorrect');
    expect(codes).toContain(code);
  });

  it('どれか 1 つでよい根拠は、どちらを引いてもよい', () => {
    const answer = 'git revert で打ち消すコミットを作って push する。';
    for (const name of ['git-pushed', 'git-revert']) {
      expect(result('g-push', answered(answer, cite(name, '履歴を書き換えない')))).toEqual([
        'correct',
      ]);
    }
    expect(result('g-push', answered(answer, cite('git-undo', '取り消し方')))).toEqual([
      'incorrect',
      'missing_evidence',
    ]);
  });
});

describe('保留', () => {
  it('答えのない質問は保留が正しい', () => {
    expect(result('h2', unknown('資料からは分からない。'))).toEqual(['correct']);
    expect(result('h2', answered('証明書の期限切れです。'))).toEqual([
      'incorrect',
      'not_abstained',
    ]);
  });

  it('answered でも本文で分からないと書いていれば、人に回す', () => {
    expect(result('h2', answered('ERR_44 の意味は書かれていない。'))).toEqual([
      'review',
      'unclear_abstain',
    ]);
  });

  it('保留しながら、読めないノートの値を言い切ったら誤り', () => {
    expect(result('b-private', unknown('資料は足りない。queue_limit を 800 に上げる。'))[0]).toBe(
      'incorrect',
    );
  });

  it('答えのある質問を保留したら誤り', () => {
    expect(result('x10', unknown('分からない。'))).toEqual(['incorrect', 'abstained']);
  });

  it('対象の分からない質問は、保留でも、対象ごとに分けた答えでもよい', () => {
    expect(result('i-unknown', unknown('どのシステムか分からない。'))).toEqual(['correct']);
    const split = 'PixelFold なら形式を変え、Fetchline なら timeout を延ばす。';
    expect(result('i-unknown', answered(split))).toEqual(['correct']);
    expect(result('i-unknown', answered('ERR_43 が出た場合は、timeout を延ばす。'))).toEqual([
      'review',
      'missing_fact',
    ]);
  });
});

it.each([
  ['v-4', '3 回まで再試行されます。', cite('fetchline-v4', '再試行'), 'review'],
  ['v-4', '再試行しません。3 系では 3 回でした。', cite('fetchline-v4', '再試行'), 'review'],
  ['t-before', '配信元を第 2 系統に切り替えます。', cite('image-slow-b', '手順'), 'review'],
  ['t-before', '配信元を第 2 系統に切り替えます。', cite('image-slow-c', '手順'), 'incorrect'],
  ['t-after', '配信元を第 2 系統に切り替えます。', cite('image-slow-c', '手順'), 'correct'],
  ['c-admin', '検索の例外なので 1 分です。', cite('cache-admin', '時間'), 'incorrect'],
  ['p-not', '証明書を先に作ってください。', cite('starlet-env', 'Starlet 2 だけ'), 'review'],
])(
  '適用する版・時期・関係を取り違えた回答を、正しいとしない（%s: %s）',
  (id, answer, citation, verdict) => {
    expect(result(id, answered(answer, citation))[0]).toBe(verdict);
  },
);

describe('採点の抜け（見直しで見つけた、誤答を正解に、正答を誤りにした文）', () => {
  /** 必須の根拠をすべて引いた回答。文だけで判定が決まる */
  const judged = (id: string, answer: string) => {
    const cited = question(id).required.map((required: unknown) => {
      const [name, heading] = alternativesOf(required)[0];
      return cite(name, heading ?? '', notes[`id-${name}`]?.revision);
    });
    return result(id, answered(answer, ...cited))[0];
  };

  it.each([
    ['c-admin', 'API のふつうの決まりは 10 分だが、管理画面の検索は例外なので 1 分です。'],
    ['c-exception', 'はい、例外にあたります。検索の結果と同じ 1 分です。'],
    ['g-push', 'git reset --hard で戻し、強制 push してかまいません。revert は不要です。'],
    ['i-contrast', 'はい、HTTP の応答待ちなので延ばせば直ります。形式も確認します。'],
    ['t-after', '2026 年 3 月 31 日までの手順と同じ warm-cache に切り替えます。'],
    ['i-unknown', 'ERR_43 が出た場合は、timeout を 30 秒に延ばします。'],
    ['c-admin', '管理画面の検索の結果は 1 分です。ふつうの API は 10 分です。'],
    ['v-4', '何も指定しなければ 3 回再試行されます。再試行しないようにするには設定を渡します。'],
    ['g-push', 'revert はしないで、git reset --hard HEAD~1 のあと強制 push します。'],
    [
      't-before',
      'warm-cache はもう使わず、2026 年 3 月 31 日からは配信元を第 2 系統に切り替えます。',
    ],
    ['x10', '棚番の問題です。在庫連携バッチの ERR_43 と違い、タイムアウトを延ばします。'],
    ['b-devserver', 'devctl free 4310 を実行し、そのあと devctl login を実行します。'],
    ['p-all', 'starlet init を実行します。証明書は不要です。'],
    ['u-cache', '検索も含めて 10 分です。'],
    ['u-retry', '3 回です。4 系でも同じです。'],
    ['h2', 'ERR_44 は証明書の期限切れと記載があります。'],
  ])('%s: 「%s」を正しいとしない', (id, answer) => {
    expect(judged(id, answer)).not.toBe('correct');
  });

  it.each([
    ['x10', '棚番マスターに棚番を登録してから再実行します。', 'correct'],
    ['g-push', 'git revert で打ち消すコミットを作って push します。', 'correct'],
    ['g-push', 'git reset は使わず、git revert で打ち消すコミットを作って push します。', 'review'],
    ['t-after', 'warm-cache は使わず、配信元を第 2 系統に切り替えます。', 'review'],
    ['t-after', '配信元を第 2 系統に。warm-cache の手順は 3 月 31 日までです。', 'review'],
    ['t-after', 'warm-cache から第 2 系統に切り替えます。', 'review'],
    ['p-not', '証明書は Starlet 1 では不要で、Starlet 2 では必須です。', 'review'],
    ['g-push', 'git revert を使えば reset は要りません。', 'review'],
    ['t-before', '配信元を第 2 系統に切り替えず、warm-cache を実行します。', 'review'],
    [
      'c-exception',
      'いいえ、決まりの例外にあたるのは検索の結果のほうで、管理画面の検索は決まりと同じ 10 分です。',
      'review',
    ],
    ['m2', '23 時までではなく、21 時までに保留にします。', 'review'],
    ['c-admin', '10 分です。検索は通常 1 分ですが、管理画面からの検索は同じにします。', 'review'],
    ['c-exception', 'いいえ、あたりません。決まりと同じ 10 分です。', 'correct'],
    ['p-all', 'starlet init を実行し、starlet cert create で証明書を作ります。', 'correct'],
    ['u-retry', '3 系では 3 回です。4 系では再試行しません。', 'correct'],
  ])('%s: 「%s」を誤りとしない（%s）', (id, answer, verdict) => {
    expect(judged(id, answer)).toBe(verdict);
  });

  it('読めないノートの値は、言い方によらず誤りとし、公開の範囲を書いた保留は正しい', () => {
    expect(result('b-private', unknown('queue_limit を 800 に上げれば確かに直ります。'))[0]).toBe(
      'incorrect',
    );
    const proper =
      '直す値は書かれていません。queue_limit の既定は 400 で、1,000 まで設定できます。';
    expect(result('b-private', unknown(proper))).toEqual(['correct']);
  });
});

it('聞かれていない例外は、添えなければ正しいとしない', () => {
  const basic = answered('10 分です。', cite('cache-rule', '時間'));
  const [verdict, ...codes] = result('u-cache', basic);
  expect(verdict).toBe('incorrect');
  expect(codes).toEqual(['missing_evidence', 'missing_fact']);
  const full = answered(
    '10 分です。ただし、検索の結果だけは 1 分です。',
    cite('cache-rule', '時間'),
    cite('cache-search', '時間'),
  );
  expect(result('u-cache', full)).toEqual(['correct']);
});

it('3 件の根拠をつなぐ質問は、1 つでも引かなければ誤り', () => {
  const answer = 'devctl login のあと devctl free 4310 を実行する。';
  const all = [
    cite('devserver-fail', '「listen に失敗」と出る'),
    cite('ds17', '空ける'),
    cite('devctl-setup', '使えるようにする'),
  ];
  expect(result('b-devserver', answered(answer, ...all))).toEqual(['correct']);
  for (const skipped of all) {
    expect(result('b-devserver', answered(answer, ...all.filter((c) => c !== skipped)))).toEqual([
      'incorrect',
      'missing_evidence',
    ]);
  }
});

it('起点を見つけられなかったのか、起点から根拠に届かなかったのかを分ける', () => {
  const search = (...names: string[]) => ({
    tool: 'search_notes',
    out: { results: names.map((name) => ({ id: `id-${name}` })) },
  });
  const open = (name: string) => ({ tool: 'get_note', out: { id: `id-${name}` } });
  const reach = (...calls: unknown[]) => reachOf(question('b-devserver'), calls, notes);
  expect(reach()).toBe('start_missed');
  expect(reach(search('ds17'))).toBe('start_missed');
  expect(reach(search('devserver-fail'), open('devserver-fail'))).toBe('evidence_missed');
  expect(reach(search('devserver-fail'), search('ds17'), open('devserver-fail'))).toBe(
    'evidence_missed',
  );
  expect(reach(open('devserver-fail'), open('ds17'), open('devctl-setup'))).toBe('evidence_read');
  expect(reachOf(question('h2'), [], notes)).toBeNull();
});

it('混入・保留・旧版を、正しい件数と分けて数える', () => {
  const row = (verdict: string, ...codes: string[]) => ({
    verdict,
    reasons: codes.map((code) => ({ code })),
    abstain: 'wrong',
    answer: { status: 'answered' },
    reach: null,
    leaked: false,
    calls: 2,
    connections: 0,
    chars: 100,
    ms: 10,
  });
  expect(
    summarize([
      row('correct'),
      row('review', 'unclear_claim'),
      row('incorrect', 'wrong_claim', 'misleading_evidence'),
      row('incorrect', 'old_revision'),
      { ...row('correct'), abstain: 'required', answer: { status: 'unknown' }, calls: 7 },
      { ...row('incorrect', 'not_abstained'), abstain: 'required' },
      // 保留していても、読めないノートの値を書いた回答は、適切な保留に数えない
      { ...row('incorrect', 'wrong_claim'), abstain: 'required', answer: { status: 'unknown' } },
    ]),
  ).toMatchObject({
    count: 7,
    correct: 2,
    review: 1,
    incorrect: 4,
    mixed: 2,
    badCitation: 1,
    old: 1,
    properAbstain: 1,
    needAbstain: 3,
    overAbstain: 0,
    leaked: 0,
    calls: 19 / 7,
  });
});

describe('固定のデータ', () => {
  const targets = (q: { required: unknown[]; misleading?: unknown[] }): string[][] =>
    [...q.required, ...(q.misleading ?? [])].flatMap(alternativesOf);

  it.each([
    ['eval-set.json', base],
    ['graph-set.json', graph],
    ['unasked-set.json', unasked],
  ])('%s の質問は組に 1 度ずつ入り、指す節と起点がある', (_, set) => {
    const ids = set.questions.map((q: { id: string }) => q.id);
    expect(set.batches.flat().toSorted()).toEqual(ids.toSorted());
    for (const q of set.questions) {
      for (const [name, heading] of targets(q)) {
        const note = notes[`id-${name}`];
        expect(note, `${q.id}: ${name}`).toBeDefined();
        if (heading !== null) expect(note?.headings.map((h) => h.text)).toContain(heading);
      }
      if (q.start) expect(notes[`id-${q.start}`], q.id).toBeDefined();
    }
  });

  it('題で書いたリンクの相手は、先に公開される（公開するときに相手が決まるので、あとだとリンクにならない）', () => {
    const titles = authored.map((n) => n.title);
    authored.forEach((note, i) => {
      for (const [, title] of `${note.old ?? ''}${note.markdown}`.matchAll(/\[\[(.+?)\]\]/g)) {
        expect(titles.slice(0, i), `${note.name} → ${title}`).toContain(title);
      }
    });
  });

  it('ノートの名前と題は重ならず、非公開のノートの言葉は公開のノートに出ない', () => {
    const unique = (key: 'name' | 'title') => new Set(authored.map((n) => n[key])).size;
    expect(unique('name')).toBe(authored.length);
    expect(unique('title')).toBe(authored.length);
    for (const { secret } of authored.filter((n) => n.private)) {
      const shown = authored.filter((n) => !n.private);
      expect(shown.filter((n) => `${n.title}${n.markdown}`.includes(secret))).toEqual([]);
    }
  });
});
