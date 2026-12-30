import { WorkerMarkdownRenderer } from '@knowledge/adapters';
import {
  type Attachment,
  exportOwnNotes,
  exportVersion,
  type NoteDraft,
  readAttachment,
  type Viewer,
} from '@knowledge/core';
import { getLogger } from '@knowledge/logger';
import { makeZip } from 'client-zip';
import type { AppDeps } from './context.js';
import { MAX_FILES, TokyoClock } from './zip-utils.js';

type Deps = Pick<
  AppDeps,
  | 'notes'
  | 'clock'
  | 'auditLogs'
  | 'webOrigin'
  | 'attachments'
  | 'storage'
  | 'comments'
  | 'settingGroups'
>;

// 大量の書き出しで公開やプレビューの変換を待たせないよう、専用のスレッドを 1 本だけ使い回す。
const parser = new WorkerMarkdownRenderer({ threads: 1 });
const logger = getLogger(['api']);

export async function ownZip(
  deps: Deps,
  viewer: Viewer,
  selection: 'all' | string[],
  versions?: ReadonlyMap<string, number>,
) {
  const notes = await exportOwnNotes(deps, viewer, selection, versions);
  return notes === null || notes === 'changed'
    ? notes
    : makeZip(logReadErrors(entries(deps, viewer, notes)));
}

function safeName(name: string) {
  return Array.from(name.normalize('NFC').replace(/[^\p{L}\p{N}\p{M}_-]+/gu, '_'))
    .slice(0, 48)
    .join('');
}

// 元の拡張子は実行形式にも偽装できる。展開後も中身に合う種類で開くようにする。
const extensions: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
  'application/pdf': 'pdf',
  'video/mp4': 'mp4',
  'video/quicktime': 'mov',
  'video/webm': 'webm',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/msword': 'doc',
  'application/vnd.ms-powerpoint': 'ppt',
  'application/vnd.ms-excel': 'xls',
  'text/html': 'html.txt',
  'text/plain': 'txt',
};

function fileName({ filename, contentType }: Attachment, index: number) {
  const stem = filename.replace(/\.[^.]*$/, '');
  const extension =
    contentType === 'text/plain' && /\.(csv|tsv)$/i.test(filename)
      ? filename.slice(-3).toLowerCase()
      : (extensions[contentType] ?? 'bin');
  return `files/${index}-${safeName(stem) || 'file'}.${extension}`;
}

// client-zip が中断時に yield へ投げる例外と区別するため、次のファイルを読む間だけ捕捉する。
async function* logReadErrors<T>(files: AsyncGenerator<T>) {
  try {
    for (;;) {
      let next: IteratorResult<T>;
      try {
        next = await files.next();
      } catch (error) {
        logger.error('自分のノートの書き出しが途中で止まった', { error });
        throw error;
      }
      if (next.done) return;
      yield next.value;
    }
  } finally {
    await files.return(undefined);
  }
}

async function* entries(deps: Deps, viewer: Viewer, notes: AsyncIterable<NoteDraft>) {
  let count = 0;
  function countEntry() {
    if (++count > MAX_FILES) throw new Error(`ZIP の上限 ${MAX_FILES} 件を超えました`);
  }
  const documents: { id: string; path: string }[] = [];
  for await (const note of notes) {
    const folder = `${documents.length + 1}-${safeName(note.title) || 'note'}/`;
    const links = note.body.includes('/files/')
      ? await parser.attachmentLinks(note.body, deps.webOrigin)
      : [];
    if (!links) throw new Error('添付へのリンクを解析できませんでした');
    let fileIndex = 0;
    const paths = new Map<string, string | null>();
    const omitted = new Set<string>();
    const parts: string[] = [];
    let start = 0;
    countEntry();
    for (const link of links) {
      if (!link.range) {
        omitted.add(link.url);
        continue;
      }
      let path = paths.get(link.id);
      if (path === undefined) {
        const file = await readAttachment(deps, viewer, link.id);
        path = file ? fileName(file.attachment, ++fileIndex) : null;
        paths.set(link.id, path);
        if (file && path) {
          countEntry();
          yield {
            name: folder + path,
            input: file.body,
            lastModified: new TokyoClock(file.attachment.createdAt),
          };
        }
      }
      if (!path) omitted.add(link.url);
      const target = path ? `./${path}${new URL(link.url).hash}` : link.url;
      parts.push(
        note.body.slice(start, link.range.from),
        link.range.bare && path ? `[${path}](${target})` : target,
      );
      start = link.range.to;
    }
    parts.push(note.body.slice(start));
    const meta = {
      title: note.title,
      id: note.id,
      tags: note.tags,
      visibility: note.visibility,
      ...exportVersion(note),
      updated_at: note.updatedAt,
      ai_generated: note.aiGenerated,
      url: `${deps.webOrigin}/me/notes/${note.id}`,
      ...(omitted.size > 0 && { omitted_attachments: [...omitted] }),
    };
    const header = Object.entries(meta)
      .map(([k, v]) => `${k}: ${JSON.stringify(v)}`)
      .join('\n');
    const path = `${folder}README.md`;
    documents.push({ id: note.id, path });
    yield {
      name: path,
      lastModified: new TokyoClock(note.updatedAt),
      input: `---\n${header}\n---\n\n${parts.join('')}`,
    };
  }
  const index = noteIndex(documents, count);
  if (index !== null)
    yield { name: 'index.md', lastModified: new TokyoClock(deps.clock.now()), input: index };
}

// 原稿の読み直しや同名の推測をせず、実際に書き出した ID と相対パスだけを残す。上限ちょうどなら原稿と添付を優先する。
export function noteIndex(documents: readonly { id: string; path: string }[], count: number) {
  if (documents.length < 2 || count >= MAX_FILES) return null;
  return documents.map(({ id, path }) => `- \`/notes/${id}\` [${path}](./${path})`).join('\n');
}
