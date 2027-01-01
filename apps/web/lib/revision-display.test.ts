import { revisionTrigger } from '@knowledge/contract';
import { describe, expect, it } from 'vitest';
import { wordsIn } from '../i18n/testing';
import {
  adjacentRevisions,
  compareBase,
  parseRevisionNumber,
  revisionAiLabel,
  revisionPagePath,
  revisionsInRange,
  revisionTriggerLabel,
} from './revision-display';

const t = wordsIn('Revisions');

describe('版のきっかけの見せ方', () => {
  it('API が返すきっかけのすべてに、利用者の言葉の名前がある', () => {
    expect(
      Object.fromEntries(
        revisionTrigger.options.map((trigger) => [trigger, revisionTriggerLabel(trigger, t)]),
      ),
    ).toEqual({
      idle: '自動作成',
      leave: '自動作成',
      max_duration: '自動作成',
      publish: '公開・確定',
      agent: 'AI による編集',
      restore: '復元',
      interrupted: '編集途中の下書き',
    });
  });

  it('AI が書いた版と、AI の編集を複製した版にだけ AI の印の説明がある', () => {
    const label = (authorType: 'agent' | 'human', copiedAgentEdits = false) =>
      revisionAiLabel({ authorType, copiedAgentEdits }, t);
    expect(label('agent')).toBe('AI が書いたバージョン');
    expect(label('human', true)).toBe('もとのノートで AI が編集した内容を含むバージョン');
    expect(label('human')).toBeNull();
  });
});

describe('URL の版の番号', () => {
  it('1 以上の整数の番号だけを読む', () => {
    expect(parseRevisionNumber('1')).toBe(1);
    expect(parseRevisionNumber('42')).toBe(42);
  });

  it('0・負の数・小数・数でないもの・先頭の 0・大きすぎる番号は、ない版として扱う', () => {
    for (const param of ['0', '-1', '1.5', 'abc', '', '01', ' 1', '1e3', '9007199254740993']) {
      expect(parseRevisionNumber(param), param).toBeNull();
    }
  });
});

describe('版の画面のパス', () => {
  it('変更点は版の番号だけ、全文は ?view=full を付ける', () => {
    expect(revisionPagePath('n 1', 3, 'diff')).toBe('/notes/n%201/revisions/3');
    expect(revisionPagePath('n 1', 3, 'full')).toBe('/notes/n%201/revisions/3?view=full');
  });

  it('選んだ比較元（?from=）を、変更点と全文を切り替えても残す', () => {
    expect(revisionPagePath('n', 5, 'diff', '2')).toBe('/notes/n/revisions/5?from=2');
    expect(revisionPagePath('n', 5, 'full', '2')).toBe('/notes/n/revisions/5?view=full&from=2');
  });

  it('比較元を選んでいなければ付けない', () => {
    expect(revisionPagePath('n', 5, 'diff', undefined)).toBe('/notes/n/revisions/5');
    expect(revisionPagePath('n', 5, 'diff', ['2', '3'])).toBe('/notes/n/revisions/5');
  });
});

describe('前後の版', () => {
  /** 版の一覧（GET /notes/{id}/revisions）の並び。新しい順で、その人が読める版だけが並ぶ */
  const listed = (...numbers: number[]) => numbers.map((number) => ({ number }));

  it('一覧に並ぶ版のうち、1 つ前（差分の比較元）と 1 つ後をたどる。読めない版の番号は飛ばす', () => {
    expect(adjacentRevisions(listed(4, 2), 4)).toEqual({ older: 2, newer: null });
    expect(adjacentRevisions(listed(4, 2), 2)).toEqual({ older: null, newer: 4 });
    expect(adjacentRevisions(listed(5, 4, 3, 2, 1), 3)).toEqual({ older: 2, newer: 4 });
  });

  it('一覧にない番号でも、その前後に並ぶ版をたどる', () => {
    expect(adjacentRevisions(listed(4, 2), 3)).toEqual({ older: 2, newer: 4 });
    expect(adjacentRevisions(listed(), 1)).toEqual({ older: null, newer: null });
  });
});

describe('差分の比較元', () => {
  const listed = (...numbers: number[]) => numbers.map((number) => ({ number }));

  it('選ばなければ、一覧で 1 つ前に並ぶ版と比べる。最初の版は比べる版がない', () => {
    expect(compareBase(listed(5, 4, 2), 5, undefined)).toEqual({ kind: 'previous', base: 4 });
    expect(compareBase(listed(5, 4, 2), 2, undefined)).toEqual({ kind: 'previous', base: null });
  });

  it('一覧に並ぶ古い版を選べば、その版と直接比べる（間の版は飛ばす）', () => {
    expect(compareBase(listed(5, 4, 2), 5, '2')).toEqual({ kind: 'chosen', base: 2 });
  });

  it('1 つ前に並ぶ版を選んだときは、選ばなかったときと同じ', () => {
    expect(compareBase(listed(5, 4, 2), 5, '4')).toEqual({ kind: 'previous', base: 4 });
  });

  it('いまは読めない版（一覧に並ばない作業版や非公開に戻した版）を選んでも比べず、1 つ前の版と比べたうえで伝える', () => {
    expect(compareBase(listed(5, 4, 2), 5, '3')).toEqual({
      kind: 'unavailable',
      requested: 3,
      base: 4,
    });
    expect(compareBase(listed(5), 5, '2')).toEqual({
      kind: 'unavailable',
      requested: 2,
      base: null,
    });
  });

  it('この版と同じか新しい版は比較元にしない', () => {
    expect(compareBase(listed(5, 4, 2), 4, '5')).toEqual({
      kind: 'unavailable',
      requested: 5,
      base: 2,
    });
    expect(compareBase(listed(5, 4, 2), 4, '4')).toEqual({
      kind: 'unavailable',
      requested: 4,
      base: 2,
    });
  });

  it('番号の形でない値と、いくつも付けた値は、選ばなかったときと同じ', () => {
    for (const from of ['abc', '0', '', ['2', '4']]) {
      expect(compareBase(listed(5, 4, 2), 5, from)).toEqual({ kind: 'previous', base: 4 });
    }
  });
});

describe('差分にまとめた版', () => {
  const listed = (...numbers: number[]) => numbers.map((number) => ({ number }));

  it('比較元より新しく、比較先までの、一覧に並ぶ版を新しい順に返す', () => {
    expect(revisionsInRange(listed(6, 5, 4, 2, 1), 2, 5)).toEqual(listed(5, 4));
  });

  it('比較元がなければ（最初の版）、比較先までのすべて', () => {
    expect(revisionsInRange(listed(2, 1), null, 1)).toEqual(listed(1));
  });
});
