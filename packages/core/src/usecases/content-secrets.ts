import type { NoteDraft } from '../domain/note.js';
import type {
  Clock,
  NoteRepository,
  SecretFinding,
  SecretScan,
  SecretScanner,
} from '../ports/index.js';

/** ノートの内容で見つかった秘密情報らしき文字列と、その場所 */
export interface ContentSecret extends SecretFinding {
  /** 題・タグ・関係の条件（relations）・本文のどれか。line は本文の行で、ほかでは 1 */
  place: 'title' | 'tags' | 'relations' | 'body';
  /** 以前全員に見せた版で見つけたなら、その番号。いま見せようとしている内容なら null */
  revision: number | null;
}

/** ノートの内容を調べた結果。complete が false なら、最後まで調べきれていない（調べたところまでの findings は返す） */
export interface ContentScan {
  findings: ContentSecret[];
  complete: boolean;
}

/**
 * 書く人が自由に書けて、公開するとほかの人に見える文字。関係は条件だけを調べる。根拠の文は、起点のものは本文にあるときだけ、
 * 相手のものは相手の公開中の版にあって読めるときだけ見せる
 */
type Content = Pick<NoteDraft, 'title' | 'tags' | 'body' | 'relations'>;

/**
 * 以前の版を調べ始めてから、次の版に進むのをやめるまでの時間（1 つの版にも別に上限がある）。版の数には上限がないので、押した人を待たせすぎない。
 * 何も見つからなかった版は検査器（CachedSecretScanner）が覚えるので、やり直せば、その分だけ先の版まで進む
 */
const SHARED_REVISIONS_LIMIT_MS = 5000;

/** 題・各タグ・各条件の間に置く行。「API key:」という題と次のタグのように、鍵の名前と値に見える組を、項目をまたいで作らせない */
const BETWEEN = '\n。\n';

/** 題・タグ・関係の条件・本文を調べる。本文のほかはつなげて 1 度に調べ、行で見分ける（題は、API からは改行を入れて送れる） */
export async function scanContent(
  scanner: SecretScanner,
  requestedBy: string,
  { title, tags, relations, body }: Content,
  revision: number | null = null,
): Promise<ContentScan> {
  const conditions = relations.flatMap(({ condition }) => condition ?? []);
  const [heading, text] = await Promise.all([
    scanner.scan([title, ...tags, ...conditions].join(BETWEEN), requestedBy),
    scanner.scan(body, requestedBy),
  ]);
  const titleLines = title.split('\n').length;
  // タグは 1 行で、前に間の行が 1 つある
  const tagLines = titleLines + tags.length * 2;
  return {
    findings: [
      ...heading.findings.map((finding) => ({
        ...finding,
        place: placeAt(finding.line, titleLines, tagLines),
        line: 1,
        revision,
      })),
      ...text.findings.map((finding) => ({ ...finding, place: 'body' as const, revision })),
    ],
    complete: heading.complete && text.complete,
  };
}

const placeAt = (
  line: number,
  titleEnd: number,
  tagsEnd: number,
): 'title' | 'tags' | 'relations' =>
  line <= titleEnd ? 'title' : line <= tagsEnd ? 'tags' : 'relations';

/** 秘密情報が見つからず、最後まで調べられたか */
export const isClean = ({ findings, complete }: SecretScan): boolean =>
  complete && findings.length === 0;

/**
 * ノートを公開にすると読めるようになる、以前全員に見せた版（履歴に並ぶ）を新しい順に調べ、見せる内容の結果 shown に足す。
 * 版が違えば、伏せた抜粋が同じでも別の秘密情報かもしれないので（どの GitHub のトークンも ghp_****）、すべての版で挙げる。
 * scanned は、shown でもう調べた版の番号（下書きを調べたなら null）。2 度は調べない。
 * 調べきれない版があるか、時間の上限を過ぎたら、そこでやめて調べきれなかったと返す
 */
export async function scanSharedRevisions(
  deps: {
    clock: Clock;
    secrets: SecretScanner;
    notes: Pick<NoteRepository, 'listRevisions' | 'findRevision'>;
  },
  requestedBy: string,
  id: string,
  shown: ContentScan,
  scanned: number | null,
): Promise<ContentScan> {
  const deadline = deps.clock.now().getTime() + SHARED_REVISIONS_LIMIT_MS;
  const findings = [...shown.findings];
  for (const { number } of await deps.notes.listRevisions(id, 'shared')) {
    if (number === scanned) continue;
    if (deps.clock.now().getTime() >= deadline) return { findings, complete: false };
    const revision = await deps.notes.findRevision(id, number, 'shared');
    // 調べる間にノートが完全に消えた。もうだれにも見せない
    if (revision === null) break;
    const scan = await scanContent(deps.secrets, requestedBy, revision, number);
    findings.push(...scan.findings);
    if (!scan.complete) return { findings, complete: false };
  }
  return { findings, complete: shown.complete };
}
