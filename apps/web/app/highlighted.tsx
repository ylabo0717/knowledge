import { highlightParts } from '../lib/search-display';
import { searchMark } from './styles';

/**
 * 探した語に一致したところ（patterns は検索の応答の highlights。lib/search-display.ts の highlightParts）を mark で示した文字（検索の結果の題と抜粋）。一致したことは色と太さで見せ、語がそろったところは
 * カードの文字（coverageText）でも伝えるので、強調だけに意味を持たせない
 */
export function Highlighted({ text, patterns }: { text: string; patterns: readonly string[] }) {
  let offset = 0;
  return highlightParts(text, patterns).map((part) => {
    const key = offset;
    offset += part.text.length;
    return part.mark ? (
      <mark key={key} className={searchMark}>
        {part.text}
      </mark>
    ) : (
      <span key={key}>{part.text}</span>
    );
  });
}
