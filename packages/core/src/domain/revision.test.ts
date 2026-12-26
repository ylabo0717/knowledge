import { describe, expect, it } from 'vitest';
import {
  countChars,
  countsAsContribution,
  type DiffLine,
  defaultRevisionSettings,
  diffStats,
  feedKindOf,
  lineDiff,
  sessionCloseReason,
} from './revision.js';

const t0 = new Date('2026-11-23T10:00:00+09:00');
const min = (m: number) => new Date(t0.getTime() + m * 60_000);

describe('sessionCloseReason', () => {
  it('10分編集が止まったら区切る', () => {
    expect(sessionCloseReason({ startedAt: t0, lastEditedAt: min(5) }, min(14))).toBeNull();
    expect(sessionCloseReason({ startedAt: t0, lastEditedAt: min(5) }, min(15))).toBe('idle');
  });

  it('60分を超えたセッションは区切る', () => {
    expect(sessionCloseReason({ startedAt: t0, lastEditedAt: min(59) }, min(60))).toBe(
      'max_duration',
    );
  });
});

describe('countChars', () => {
  it('空白を除いて数え、日本語も1文字ずつ数える', () => {
    expect(countChars('日本語 の\nメモ')).toBe(6);
  });
});

describe('diffStats', () => {
  it('増えた行と消えた行の文字数を数える', () => {
    expect(diffStats('a\nbb', 'a\nccc')).toEqual({ added: 3, removed: 2 });
  });

  it('改行の書き方（CRLF・CR・LF）だけが違う行は、同じ行として数えない', () => {
    // 改行をそろえる前に保存した版には、CRLF のままの本文がある
    expect(diffStats('a\r\nbb\rc', 'a\nbb\nc。')).toEqual({ added: 2, removed: 1 });
  });
});

describe('feedKindOf', () => {
  const base = { lastFeedAt: null, now: t0 };

  it('初めての公開は100文字以上で新規として流す', () => {
    expect(feedKindOf({ ...base, previousBody: null, body: 'あ'.repeat(99) })).toBeNull();
    expect(feedKindOf({ ...base, previousBody: null, body: 'あ'.repeat(100) })).toBe('new');
  });

  it('2回目からは200文字以上か20%以上の書き足しを、書き足しとして流す', () => {
    const prev = 'い'.repeat(2000);
    expect(
      feedKindOf({ ...base, previousBody: prev, body: `${prev}\n${'う'.repeat(199)}` }),
    ).toBeNull();
    expect(feedKindOf({ ...base, previousBody: prev, body: `${prev}\n${'う'.repeat(200)}` })).toBe(
      'update',
    );
    const small = 'え'.repeat(100);
    expect(feedKindOf({ ...base, previousBody: small, body: `${small}\n${'お'.repeat(20)}` })).toBe(
      'update',
    );
  });

  it('24時間以内に流したノートの書き足しは流さず、24時間たてば流す', () => {
    const prev = 'き'.repeat(100);
    const input = { ...base, previousBody: prev, body: `${prev}\n${'か'.repeat(500)}` };
    const cooldown = defaultRevisionSettings.feedCooldownMs;
    expect(feedKindOf({ ...input, lastFeedAt: new Date(t0.getTime() - cooldown + 1) })).toBeNull();
    expect(feedKindOf({ ...input, lastFeedAt: new Date(t0.getTime() - cooldown) })).toBe('update');
  });

  describe('フィードに流れるかを分ける 6 つの場面（いまの判定を固定する。閾値や数え方を変えるときは、この表を見直す）', () => {
    const hours = (h: number) => new Date(t0.getTime() - h * 3_600_000);
    // 先頭を 0〜5 にした、40 文字ずつの異なる 6 つの段落。合わせて 240 文字
    const parts = [0, 1, 2, 3, 4, 5].map((d) => `${d}${'あ'.repeat(39)}`);
    /** 1 つ目の段落の先頭の 0 だけを 9 に変える（1 文字の修正） */
    const fixFirstDigit = (body: string) => body.replace(/^0/, '9');
    const oneLine = parts.join('');
    const sixLines = parts.join('\n');
    const appended = `${oneLine}\n${'い'.repeat(200)}`;

    it.each([
      { case: '初回 99 文字', previousBody: null, body: 'あ'.repeat(99), at: 0, kind: null },
      { case: '初回 100 文字', previousBody: null, body: 'あ'.repeat(100), at: 0, kind: 'new' },
      {
        case: '240 文字の 1 行の数字 1 字を変え、25 時間後に公開する（行全体の 240 文字を追加と数える）',
        previousBody: oneLine,
        body: fixFirstDigit(oneLine),
        at: 25,
        kind: 'update',
      },
      {
        case: '同じ内容を 40 文字ずつ 6 行にして同じ変更をし、25 時間後に公開する（追加は 40 文字）',
        previousBody: sixLines,
        body: fixFirstDigit(sixLines),
        at: 25,
        kind: null,
      },
      {
        case: '240 文字の末尾に新しい行で 200 文字を足し、23 時間後に公開する',
        previousBody: oneLine,
        body: appended,
        at: 23,
        kind: null,
      },
      {
        case: '同じ追加を 24 時間後に公開する',
        previousBody: oneLine,
        body: appended,
        at: 24,
        kind: 'update',
      },
    ] as const)('$case → $kind', ({ previousBody, body, at, kind }) => {
      expect(feedKindOf({ previousBody, body, lastFeedAt: hours(at), now: t0 })).toBe(kind);
    });
  });

  it('初めての公開は、24時間以内に流したことがあっても流す', () => {
    const recent = new Date(t0.getTime() - defaultRevisionSettings.feedCooldownMs + 1);
    expect(
      feedKindOf({ ...base, lastFeedAt: recent, previousBody: null, body: 'か'.repeat(500) }),
    ).toBe('new');
  });
});

describe('countsAsContribution', () => {
  it('AI の版は草に数えない', () => {
    expect(countsAsContribution('human')).toBe(true);
    expect(countsAsContribution('agent')).toBe(false);
  });
});

describe('lineDiff', () => {
  /** 差分のうち、同じ行と op の行だけを並べ直した本文 */
  const rebuild = (lines: DiffLine[], op: 'delete' | 'insert') =>
    lines
      .filter((l) => l.op === 'equal' || l.op === op)
      .map((l) => l.text)
      .join('\n');

  /** 再現できる乱数（mulberry32） */
  const random = (seed: number) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  /** 最長共通部分列の長さ（行の数）。差分が最小かを確かめる基準 */
  const lcsLength = (a: string[], b: string[]) => {
    let prev = new Array<number>(b.length + 1).fill(0);
    for (const x of a) {
      const row = [0];
      b.forEach((y, j) => {
        row.push(x === y ? (prev[j] ?? 0) + 1 : Math.max(prev[j + 1] ?? 0, row[j] ?? 0));
      });
      prev = row;
    }
    return prev[b.length] ?? 0;
  };

  it('変わった行を、前後の同じ行とともに、消した行と足した行として返す', () => {
    expect(lineDiff('題\n古い行\n終わり', '題\n新しい行\n終わり')).toEqual([
      { op: 'equal', text: '題' },
      { op: 'delete', text: '古い行' },
      { op: 'insert', text: '新しい行' },
      { op: 'equal', text: '終わり' },
    ]);
  });

  it('改行の書き方（CRLF・CR・LF）だけが違う行は、同じ行とする', () => {
    expect(lineDiff('題\r\n本文\r終わり', '題\n本文\n終わり。')).toEqual([
      { op: 'equal', text: '題' },
      { op: 'equal', text: '本文' },
      { op: 'delete', text: '終わり' },
      { op: 'insert', text: '終わり。' },
    ]);
  });

  it('空の本文は行のない本文として比べる', () => {
    expect(lineDiff('', '')).toEqual([]);
    expect(lineDiff('', 'a\nb')).toEqual([
      { op: 'insert', text: 'a' },
      { op: 'insert', text: 'b' },
    ]);
    expect(lineDiff('a', '')).toEqual([{ op: 'delete', text: 'a' }]);
  });

  it('同じ行と消した行を並べると前の本文に、同じ行と足した行を並べるとあとの本文になる。変わった行の数は最も少なく、ひとまとまりの変更では消した行を先に並べる', () => {
    const next = random(20261130);
    const body = () =>
      Array.from({ length: Math.floor(next() * 12) }, () => 'abc'[Math.floor(next() * 3)]).join(
        '\n',
      );
    for (let i = 0; i < 500; i++) {
      const before = body();
      const after = body();
      const diff = lineDiff(before, after);
      expect(rebuild(diff, 'delete')).toBe(before);
      expect(rebuild(diff, 'insert')).toBe(after);
      const lines = (t: string) => (t === '' ? [] : t.split('\n'));
      expect(diff.filter((l) => l.op === 'equal')).toHaveLength(
        lcsLength(lines(before), lines(after)),
      );
      const ops = diff.map((l) => l.op).join(' ');
      expect(ops).not.toMatch(/insert delete/);
    }
  });

  it('探す手間が上限を超えたら、最小の差分を探すのをやめ、変わった範囲をすべて消してすべて足したものとして返す', () => {
    // 1 行おきに書き換えた 1 万行。最小の差分なら書き換えていない 5000 行が同じ行として残るが、
    // 探す手間（比べる位置の数）は変わった行の数の 2 乗ほどになり、上限を超える
    const count = 10_001;
    const before = Array.from({ length: count }, (_, i) => `${i} 行目`);
    const after = before.map((line, i) => (i % 2 === 0 ? `${line}（書き換え）` : line));
    const diff = lineDiff(before.join('\n'), after.join('\n'));
    expect(rebuild(diff, 'delete')).toBe(before.join('\n'));
    expect(rebuild(diff, 'insert')).toBe(after.join('\n'));
    expect(diff.map((l) => l.op)).toEqual([
      ...Array<string>(count).fill('delete'),
      ...Array<string>(count).fill('insert'),
    ]);
  });

  it('長い本文でも、変わった行が少なければ最小の差分を返す', () => {
    const before = Array.from({ length: 100_000 }, (_, i) => `${i} 行目`);
    const after = before.map((line, i) => (i % 10_000 === 5 ? `${i} 行目を書き直した` : line));
    const diff = lineDiff(before.join('\n'), after.join('\n'));
    expect(diff.filter((l) => l.op === 'delete')).toHaveLength(10);
    expect(diff.filter((l) => l.op === 'insert')).toHaveLength(10);
    expect(rebuild(diff, 'insert')).toBe(after.join('\n'));
  });
});
