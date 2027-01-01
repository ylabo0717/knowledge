import type { Words } from '../i18n/words';
import type { RevisionSummary } from './api';

/** 版の履歴と版の全文の画面での、版の見せ方 */

/**
 * 版を区切ったきっかけの、利用者に見せる名前。
 * 編集が止まった・画面を離れた（いまは使わない）・長すぎたは、利用者にはどれも編集のひとまとまりなので同じ名前にする。
 * interrupted は、AI の書き込みか版の復元で上書きする前の下書きを版にしたもの
 */
export function revisionTriggerLabel(
  trigger: RevisionSummary['trigger'],
  t: Words<'Revisions'>,
): string {
  switch (trigger) {
    case 'idle':
    case 'leave':
    case 'max_duration':
      return t('trigger.auto');
    default:
      return t(`trigger.${trigger}`);
  }
}

/** 版の履歴に出すノートの題。持ち主にはいまの下書きの題、ほかの人には見せた版のうち最後のものの題 */
export const historyNoteTitle = (
  draft: { title: string } | null,
  revisions: readonly { title: string }[],
): string => draft?.title ?? revisions[0]?.title ?? '';

/** 版の AI の印。AI の編集を含まない、人が書いた版なら null */
export function revisionAiLabel(
  revision: Pick<RevisionSummary, 'authorType' | 'copiedAgentEdits'>,
  t: Words<'Revisions'>,
): string | null {
  if (revision.authorType === 'agent') return t('ai');
  return revision.copiedAgentEdits ? t('aiCopied') : null;
}

/** URL（/notes/{id}/revisions/{number}）の版の番号。1 以上の整数を、先頭に 0 を付けずに書いたものだけを読み、ほかは null */
export function parseRevisionNumber(param: string): number | null {
  if (!/^[1-9][0-9]*$/.test(param)) return null;
  const number = Number(param);
  return Number.isSafeInteger(number) ? number : null;
}

/** 版の画面の見せ方。diff は比較元の版からの差分（既定）、full はこの版の Markdown の全文 */
export type RevisionPageView = 'diff' | 'full';

/**
 * 版の画面（/notes/{id}/revisions/{number}）のパス。全文は ?view=full を付ける。
 * from は URL の ?from= の値（選んだ比較元）で、変更点と全文を切り替えても残す。全文では使わないが、変更点に戻ったときに要る
 */
export function revisionPagePath(
  id: string,
  number: number,
  view: RevisionPageView,
  from?: string | string[],
): string {
  const query = new URLSearchParams();
  if (view === 'full') query.set('view', 'full');
  if (typeof from === 'string') query.set('from', from);
  const path = `/notes/${encodeURIComponent(id)}/revisions/${number}`;
  return query.size === 0 ? path : `${path}?${query}`;
}

/**
 * 版の画面の、1 つ前の版（差分の比較元）と 1 つ後の版の番号。なければ null。
 * revisions は版の一覧（GET /notes/{id}/revisions）の並び（新しい順）で、その人が読める版だけが並ぶ。
 * ほかの人には見せた版だけが並ぶので、番号の飛んだ版をたどる
 */
export function adjacentRevisions(
  revisions: Pick<RevisionSummary, 'number'>[],
  number: number,
): { older: number | null; newer: number | null } {
  return {
    older: revisions.find((r) => r.number < number)?.number ?? null,
    newer: revisions.findLast((r) => r.number > number)?.number ?? null,
  };
}

/** 版の画面の差分の比較元 */
export type CompareBase =
  /** 一覧で 1 つ前に並ぶ版（既定）。null なら比べる版がない（最初の版か、それより前に読める版がない） */
  | { kind: 'previous'; base: number | null }
  /** 読む人が選んだ、1 つ前に並ぶ版より古い版（?from=）。間の版は飛ばして直接比べる */
  | { kind: 'chosen'; base: number }
  /** 選んだ版（requested）がいまは一覧に並ばないか、この版より古くない。1 つ前の版と比べ、そのことを伝える */
  | { kind: 'unavailable'; requested: number; base: number | null };

/**
 * 版の画面の差分の比較元。from は URL の ?from= の値。比較元は一覧に並ぶ（その人がいま読める）この版より古い版だけで、
 * 途中の読めない版を比較元にしない（API も一覧に並ばない版との差分は 404 にする）。番号の形でない from は付けなかったものとする
 */
export function compareBase(
  revisions: Pick<RevisionSummary, 'number'>[],
  number: number,
  from: string | string[] | undefined,
): CompareBase {
  const { older } = adjacentRevisions(revisions, number);
  const requested = typeof from === 'string' ? parseRevisionNumber(from) : null;
  if (requested === null || requested === older) return { kind: 'previous', base: older };
  if (requested < number && revisions.some((r) => r.number === requested)) {
    return { kind: 'chosen', base: requested };
  }
  return { kind: 'unavailable', requested, base: older };
}

/** 比較元（base）より新しく比較先（number）までの、一覧に並ぶ版（新しい順）。差分にまとめて入っている版 */
export function revisionsInRange<T extends Pick<RevisionSummary, 'number'>>(
  revisions: T[],
  base: number | null,
  number: number,
): T[] {
  return revisions.filter((r) => r.number > (base ?? 0) && r.number <= number);
}
