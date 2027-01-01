import type { EditSuggestion, ListedSuggestion } from './api';

/** 提案を閉じた形。withdrawn は、確かめている間に提案元が取り下げた */
export type SuggestionOutcome = Exclude<EditSuggestion['status'], 'open'>;

type Content = EditSuggestion['content'];
export type ContentOf<K extends Content['kind']> = Extract<Content, { kind: K }>;

/** 一緒に並べて決める提案のまとまり。本文の案（text。修正と、読むだけの指摘）か、ほかのノートとの関係（relation） */
export type SuggestionGroup = 'text' | 'relation';
export const groupOf = ({ kind }: Content): SuggestionGroup =>
  kind === 'relation' ? 'relation' : 'text';

/** 編集画面からレビューを頼む AI の名前。製品の名前なので、どの言語でも同じ */
export const REVIEW_AGENT_NAMES = {
  claude_code: 'Claude Code',
  codex: 'Codex CLI',
  copilot: 'GitHub Copilot CLI',
} satisfies Record<Extract<EditSuggestion['origin'], { kind: 'review' }>['agent'], string>;

export interface SuggestionRow {
  suggestion: ListedSuggestion;
  /** 決めた結果。まだ決めていなければ null */
  outcome: SuggestionOutcome | null;
}

/** この画面で決めた（か、決めようとして、もう閉じていると分かった）提案。opening は、決めたときが何回目に開いたダイアログか */
export interface DecidedSuggestion extends SuggestionRow {
  outcome: SuggestionOutcome;
  opening: number;
}

/**
 * ダイアログに並べる提案。決めたものは、読み直した一覧にもうなくても、ダイアログを閉じるまで同じ所に結果を出しておく
 * （押したとたんに消えると、どうなったかが分からず、続きを読んでいた所も動く）。
 * 一覧を読み直せないか、決める前に読んだ一覧が遅れて届いても、決めたものをまだ決めていないようには見せない
 */
export function suggestionRows(
  listed: readonly ListedSuggestion[],
  decided: readonly DecidedSuggestion[],
  opening: number,
): SuggestionRow[] {
  const closed = new Set(decided.map(({ suggestion }) => suggestion.id));
  const place = ({ suggestion: { createdAt, id } }: SuggestionRow) => createdAt + id;
  return [
    ...listed
      .filter(({ id }) => !closed.has(id))
      .map((suggestion) => ({ suggestion, outcome: null })),
    ...decided.filter((row) => row.opening === opening),
  ].sort((a, b) => (place(a) < place(b) ? -1 : 1));
}

/** 直す文の前後に出す、段落の文字の数 */
const AROUND = 40;

/** 直す文の前後。長い段落は途中で切って「…」を付け、どこを直すかを見失わせない。絵文字は割らない */
export function aroundOriginal({ paragraph, start, original }: ContentOf<'text'>): {
  before: string;
  after: string;
} {
  const before = [...paragraph.slice(0, start)];
  const after = [...paragraph.slice(start + original.length)];
  return {
    before: (before.length > AROUND ? '…' : '') + before.slice(-AROUND).join(''),
    after: after.slice(0, AROUND).join('') + (after.length > AROUND ? '…' : ''),
  };
}

/**
 * 根拠が URL だけなら、リンクにできるその URL。ほかの文と混ざっていれば null（どこまでが URL かを推測しない）。
 * 「\」や似た形の文字で、見た目と違うホストを指せるので、実際に開く形で返す
 */
export function evidenceUrl(evidence: string): string | null {
  return /^https?:\/\/\S+$/i.test(evidence) && URL.canParse(evidence)
    ? new URL(evidence).href
    : null;
}
