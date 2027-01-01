import { parentPort } from 'node:worker_threads';
import type { BodyFile, MentionTarget, NoteLink } from '@knowledge/core';
import {
  attachmentLinks,
  HtmlTooLargeError,
  type LinkRef,
  publishedTitleTargets,
  renderNote,
  textBlocks,
} from '@knowledge/markdown';

/**
 * worker スレッドで動く、Markdown の変換の本体。WorkerMarkdownRenderer（worker.ts）が起動し、
 * 本文と、内部リンクのリンク先・@ユーザー名 で呼んだ人・本文に書いたファイル（resolve が返したもの）を送ると、HTML・リンク・見出し・抜粋・リンクのまわり・呼んだ人を返す。
 * HTML の [[タイトル]] と #番号 のリンクと、返すリンクのリンク先は、どちらも送られたリンク先から決める。
 * Node が型を取り除いてそのまま読むので、TypeScript だけの書き方（enum など）は使わない。ここから読む
 * パッケージ（@knowledge/markdown など）の中の相対パスの import は、.js ではなく .ts の拡張子で書く
 */
const port = parentPort;
if (port === null) throw new Error('worker スレッドとして起動してください');
type Request = {
  markdown: string;
  targets: NoteLink[];
  people: MentionTarget[];
  files: BodyFile[];
  idPrefix?: string;
};
type WorkerRequest =
  | Request
  | { markdown: string; origin: string }
  | { body: string; renderedHtml: string }
  | { blocksOf: string };
/** 大きくなりすぎる本文は、時間切れと同じく変換しきれなかったことを表す null にする */
const nullIfTooLarge = (error: unknown) => {
  if (error instanceof HtmlTooLargeError) return null;
  throw error;
};
port.on('message', async (request: WorkerRequest) => {
  if ('renderedHtml' in request) {
    port.postMessage(publishedTitleTargets(request.body, request.renderedHtml));
    return;
  }
  if ('origin' in request) {
    port.postMessage(attachmentLinks(request.markdown, request.origin));
    return;
  }
  if ('blocksOf' in request) {
    const blocks = (async () => textBlocks(request.blocksOf))();
    port.postMessage(await blocks.catch(nullIfTooLarge));
    return;
  }
  const { markdown, targets, people, files, idPrefix } = request;
  const byTitle = new Map<string, NoteLink>();
  const byNumber = new Map<number, string | null>();
  const byId = new Map<string, string | null>();
  for (const l of targets) {
    if (l.kind === 'title') byTitle.set(l.title, l);
    else if (l.kind === 'number') byNumber.set(l.number, l.targetId);
    else byId.set(l.id, l.targetId);
  }
  const targetOf = (ref: LinkRef): string | null =>
    (ref.kind === 'title'
      ? byTitle.get(ref.title)?.targetId
      : ref.kind === 'number'
        ? byNumber.get(ref.number)
        : byId.get(ref.id)) ?? null;
  const byHandle = new Map(people.map((p) => [p.handle, p.userId]));
  const byFile = new Map(files.map((file) => [file.attachmentId, file]));
  const rendered = await renderNote(markdown, {
    resolveTitle: (title) => {
      const link = byTitle.get(title);
      return link?.unresolved ? { reason: link.unresolved } : (link?.targetId ?? undefined);
    },
    idPrefix,
    resolveNumber: (number) => byNumber.get(number) ?? undefined,
    resolveMention: (handle) => byHandle.get(handle),
    resolveFile: (attachmentId) => byFile.get(attachmentId),
  }).catch(nullIfTooLarge);
  port.postMessage(
    rendered && {
      ...rendered,
      links: rendered.links.map((ref) => ({ ...ref, targetId: targetOf(ref) })),
    },
  );
});
// 読み込み終えたことを知らせる
port.postMessage('ready');
