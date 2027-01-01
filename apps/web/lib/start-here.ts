import type { SiteGuideMarkdown } from './api';
import { bookPath } from './books';

/** 使い始めた人に、最初に読んでもらうノートか本 */
export type StartHere = NonNullable<SiteGuideMarkdown['startHere']>;

const PAGE_URL =
  /^(?:https?:\/\/[^/?#]+)?\/(note|book)s\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(?![^/?#])/i;

/** 入力した、ノートか本のページの URL（パスだけでもよい）が指すもの。空なら null、ほかのページなら undefined */
export function startHereIn(input: string): StartHere | null | undefined {
  const url = input.trim();
  if (url === '') return null;
  const [, kind, id] = PAGE_URL.exec(url) ?? [];
  if (kind === undefined || id === undefined) return undefined;
  return { kind: kind.toLowerCase() === 'book' ? 'book' : 'note', id: id.toLowerCase() };
}

/** 選んだもののページのパス */
export const startHerePath = ({ kind, id }: StartHere): string =>
  kind === 'book' ? bookPath(id) : `/notes/${id}`;
