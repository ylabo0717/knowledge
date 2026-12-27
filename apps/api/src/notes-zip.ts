import { BARE_URL_BREAK, notesZip, trimBareUrlEnd } from '@knowledge/contract';
import { exportPublicNotes, FILE_ID_PATTERN, type PublicNote } from '@knowledge/core';
import { getLogger } from '@knowledge/logger';
import { makeZip } from 'client-zip';
import { Hono } from 'hono';
import { authenticateRoute } from './authenticate.js';
import type { AppDeps } from './context.js';

/**
 * すべての公開ノートを、1 件 1 ファイルの Markdown にした ZIP で返すルート（GET /api/v1/notes.zip）。
 * 応答が JSON でないので、note-markdown.ts と同じく oRPC の手続きにせず Hono のルートで受ける。
 * まとめて持ち出すだけで、どのノートを読んだとも言えないので、閲覧には記録しない
 */
export function notesZipRoute(deps: AppDeps) {
  return new Hono().get('/notes.zip', async (c) => {
    const viewer = await authenticateRoute(deps, c, notesZip);
    if (viewer instanceof Response) return viewer;
    const notes = await exportPublicNotes(deps, viewer);
    return c.body(makeZip(zipFiles(notes, deps.webOrigin)), 200, {
      'content-type': 'application/zip',
      'content-disposition': 'attachment; filename="knowledge-notes.zip"',
    });
  });
}

const logger = getLogger(['api']);

/**
 * ZIP に入れるノートの数の上限。client-zip は件数だけが多いときに ZIP64 の印を書かず、65,536 件からは件数の合わない
 * 読めない ZIP になる
 */
const MAX_FILES = 65_535;

/** ZIP に入れるファイルを順に作る。応答を始めたあとの失敗は 500 にできないので、記録してから投げ、ダウンロードを途中で切る */
async function* zipFiles(notes: Awaited<ReturnType<typeof exportPublicNotes>>, webOrigin: string) {
  for (let files = 1; ; files++) {
    let next: Awaited<ReturnType<typeof notes.next>>;
    // yield を try に入れない。受け取る側がやめると client-zip が yield の所に例外を投げ込み、読む失敗と見分けられなくなる
    try {
      next = await notes.next();
      if (!next.done && files > MAX_FILES) {
        throw new Error(`公開ノートが ZIP に入れられる ${MAX_FILES} 件を超えた`);
      }
    } catch (error) {
      logger.error('公開ノートの書き出しが途中で止まった', { error });
      throw error;
    }
    if (next.done) return;
    const note = next.value;
    yield {
      // 番号は変わらず、本文の #番号 のリンクとも合う
      name: `${note.number}.md`,
      lastModified: new TokyoClock(note.updatedAt),
      input: markdownFile(note, webOrigin),
    };
  }
}

const ATTACHMENT_PREFIX = new RegExp(
  String.raw`(?:(?<![a-z])https?://[^/\\\s]+|(?<=^|[\s(<]))${FILE_ID_PATTERN}`,
  'gi',
);
const LINK_NAME = /^[^/\\\s)?#<>"]+(?=[\s)?#<>"]|$)/;
const BARE_NAME = new RegExp(
  String.raw`^(?:(?!${BARE_URL_BREAK.source})[^/\\\s)?#<>"])+(?=[\s)?#<>"]|$|${BARE_URL_BREAK.source})`,
  'u',
);

function omittedAttachments(body: string, webOrigin: string): string[] {
  const urls = new Map<string, string>();
  for (const match of body.matchAll(ATTACHMENT_PREFIX)) {
    const [prefix, id = ''] = match;
    let start = match.index;
    while (start > 0 && /\s/.test(body.charAt(start - 1))) start--;
    const explicit = body[match.index - 1] === '<' || body.slice(start - 2, start) === '](';
    const rest = body.slice(match.index + prefix.length);
    const name = (explicit ? LINK_NAME : BARE_NAME).exec(rest)?.[0];
    if (!name) continue;
    const url = URL.parse(prefix + (explicit ? name : trimBareUrlEnd(name)), webOrigin);
    if (url?.origin !== webOrigin || url.pathname.endsWith('/')) continue;
    const key = id.toLowerCase();
    if (!urls.has(key)) urls.set(key, `${webOrigin}${url.pathname}`);
  }
  return [...urls.values()];
}

/** ノート 1 件のファイル。値は JSON の書き方（YAML としても正しい）で書き、題に改行や --- があっても先頭の YAML の外に出さない */
function markdownFile(note: PublicNote, webOrigin: string): string {
  const attachments = omittedAttachments(note.body, webOrigin);
  const meta = {
    id: note.id,
    number: note.number,
    title: note.title,
    url: `${webOrigin}/notes/${note.id}`,
    author: note.owner.handle,
    author_name: note.owner.displayName,
    tags: note.tags,
    updated_at: note.updatedAt,
    ai_generated: note.aiGenerated,
    last_edited_by: note.lastEditedByType,
    status: note.status,
    ...(attachments.length > 0 && { omitted_attachments: attachments }),
  };
  const lines = Object.entries(meta).map(([key, value]) => `${key}: ${JSON.stringify(value)}`);
  return `---\n${lines.join('\n')}\n---\n\n${note.body}`;
}

/**
 * ZIP に入れる日時。ZIP の日時は時差を持たず、client-zip はサーバーの時間帯の時計（getHours など）で書く。夏時間のある
 * 時間帯には存在しない時刻があり、Date をずらすだけでは合わないので、時計の値として日本時間を返す
 */
class TokyoClock extends Date {
  private readonly shifted = new Date(this.getTime() + 9 * 60 * 60 * 1000);
  override getFullYear() {
    return this.shifted.getUTCFullYear();
  }
  override getMonth() {
    return this.shifted.getUTCMonth();
  }
  override getDate() {
    return this.shifted.getUTCDate();
  }
  override getHours() {
    return this.shifted.getUTCHours();
  }
  override getMinutes() {
    return this.shifted.getUTCMinutes();
  }
  override getSeconds() {
    return this.shifted.getUTCSeconds();
  }
}
