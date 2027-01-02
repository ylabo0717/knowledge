import {
  BARE_URL_BREAK,
  notesZip,
  ownExportInput,
  ownNotesZip,
  trimBareUrlEnd,
} from '@knowledge/contract';
import {
  exportPublicNotes,
  FILE_ID_PATTERN,
  type PublicNote,
  siteSettings,
  type Viewer,
} from '@knowledge/core';
import { getLogger } from '@knowledge/logger';
import { makeZip } from 'client-zip';
import { Hono } from 'hono';
import type { z } from 'zod';
import { authenticateRoute } from './authenticate.js';
import type { AppDeps } from './context.js';
import { ownZip } from './own-zip.js';
import { problemResponse, toProblem } from './problem.js';
import { MAX_FILES, ZipClock } from './zip-utils.js';

type OwnExport = z.output<typeof ownExportInput>;

/** 書き出しに選んだノートの ID ごとの、確かめたバージョン。照合しないなら undefined */
export const exportVersions = (input: OwnExport) =>
  input.mode === 'selected' && input.version
    ? new Map(input.id.map((id, i) => [id, Number(input.version?.[i])]))
    : undefined;

/** 自分のノートの ZIP。応答を始める前に分かる失敗は、契約のエラーで返す */
export async function ownZipResponse(deps: AppDeps, viewer: Viewer, input: OwnExport) {
  const { errorMap } = ownNotesZip['~orpc'];
  const selection = input.mode === 'all' ? 'all' : input.id;
  const stream = await ownZip(deps, viewer, selection, exportVersions(input));
  if (stream === 'changed') {
    return problemResponse(toProblem({ code: 'CONFLICT', ...errorMap.CONFLICT }));
  }
  if (stream === null) {
    return problemResponse(toProblem({ code: 'NOT_FOUND', ...errorMap.NOT_FOUND }));
  }
  return new Response(stream, {
    headers: {
      'content-type': 'application/zip',
      'content-disposition': 'attachment; filename="my-notes.zip"',
    },
  });
}

/** 全員の公開ノートの ZIP。管理者でなければ 403 */
export async function publicZipResponse(deps: AppDeps, viewer: Viewer) {
  const notes = await exportPublicNotes(deps, viewer);
  if (notes === null) {
    return problemResponse(
      toProblem({ code: 'FORBIDDEN', ...notesZip['~orpc'].errorMap.FORBIDDEN }),
    );
  }
  const { timeZone } = await siteSettings(deps);
  return new Response(makeZip(zipFiles(notes, deps.webOrigin, timeZone)), {
    headers: {
      'content-type': 'application/zip',
      'content-disposition': 'attachment; filename="knowledge-notes.zip"',
    },
  });
}

export function notesZipRoute(deps: AppDeps) {
  const app = new Hono();
  app.get('/notes.zip', async (c) => {
    const viewer = await authenticateRoute(deps, c, notesZip);
    if (viewer instanceof Response) return viewer;
    return publicZipResponse(deps, viewer);
  });
  app.post('/me/notes.zip', async (c) => {
    const viewer = await authenticateRoute(deps, c, ownNotesZip);
    if (viewer instanceof Response) return viewer;
    const { errorMap } = ownNotesZip['~orpc'];
    const badRequest = () =>
      problemResponse(toProblem({ code: 'BAD_REQUEST', ...errorMap.BAD_REQUEST }));
    if (
      c.req.header('content-type')?.split(';')[0]?.trim().toLowerCase() !==
      'application/x-www-form-urlencoded'
    )
      return badRequest();
    const form = new URLSearchParams(await c.req.text());
    if (form.getAll('mode').length !== 1) return badRequest();
    const parsed = ownExportInput.safeParse({
      ...Object.fromEntries(form),
      ...(form.has('id') && { id: form.getAll('id') }),
      ...(form.has('version') && { version: form.getAll('version') }),
    });
    if (!parsed.success) return badRequest();
    return ownZipResponse(deps, viewer, parsed.data);
  });
  return app;
}

const logger = getLogger(['api']);

/** ZIP に入れるファイルを順に作る。応答を始めたあとの失敗は 500 にできないので、記録してから投げ、ダウンロードを途中で切る */
async function* zipFiles(
  notes: AsyncGenerator<PublicNote, void, undefined>,
  webOrigin: string,
  timeZone: string,
) {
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
      lastModified: new ZipClock(note.updatedAt, timeZone),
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
