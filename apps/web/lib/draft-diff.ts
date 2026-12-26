import { type Draft, sameTags } from './autosave';

/**
 * 保存の食い違い（409）で見せる、手元（この画面）の題・タグ・絵文字・AI 生成の印・本文と、サーバーの最新の下書きとの差。違わないものは null。
 * 本文は、前後の同じ行を除いた残り（最初に違う行から最後に違う行まで）を出す。どちらの内容を残すかを選ぶには、
 * どこが違うかが分かれば足りるので、行ごとの差分（版の画面）までは作らない
 */
export interface DraftDiff {
  title: { local: string; latest: string } | null;
  /** タグは表記をそろえて（API が保存するときと同じ）比べ、違えば両方の並びを出す */
  tags: { local: string[]; latest: string[] } | null;
  /** 絵文字。違えば両方を出す（付けていなければ null） */
  emoji: { local: string | null; latest: string | null } | null;
  aiGenerated: { local: boolean; latest: boolean } | null;
  /** line は違う行の始まり（1 から数える）。local と latest はそこから最後に違う行までで、足しただけ・消しただけなら片方は空 */
  body: { line: number; local: string[]; latest: string[] } | null;
}

export function draftDiff(local: Draft, latest: Draft): DraftDiff {
  return {
    title: local.title === latest.title ? null : { local: local.title, latest: latest.title },
    tags: sameTags(local.tags, latest.tags) ? null : { local: local.tags, latest: latest.tags },
    emoji: local.emoji === latest.emoji ? null : { local: local.emoji, latest: latest.emoji },
    aiGenerated:
      local.aiGenerated === latest.aiGenerated
        ? null
        : { local: local.aiGenerated, latest: latest.aiGenerated },
    body: local.markdown === latest.markdown ? null : bodyDiff(local.markdown, latest.markdown),
  };
}

/** 改行をそろえる前に保存した下書きには CRLF のものがあり、エディターは LF にそろえるので、改行の書き方は差に数えない */
const linesOf = (body: string) => body.split(/\r\n?|\n/);

function bodyDiff(local: string, latest: string): DraftDiff['body'] {
  const a = linesOf(local);
  const b = linesOf(latest);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  if (start === endA && start === endB) return null;
  return { line: start + 1, local: a.slice(start, endA), latest: b.slice(start, endB) };
}
