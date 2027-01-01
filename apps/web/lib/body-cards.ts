import type { ApiClient, CommentThread, LinkCard, LinkPreview } from './api';
import { fillBodyWords } from './body-words';
import { writtenComments } from './comment-pages';
import { fillExternalVideos } from './external-video';
import { withFileCards } from './file-cards';
import { fillLinkCards } from './link-cards';
import {
  addLinkPreviewButtons,
  fetchLinkPreviews,
  linkPreviewIds,
  type UnavailableLink,
} from './link-previews';
import { fillNoteCards, noteCardIds } from './note-cards';
import type { BodyWords } from './note-display';

/** カードを埋めるのに使う API。読む人ごとに読めるかが違うので、本人の Cookie で呼ぶもの（サーバーなら serverApi、ブラウザーなら browserApi） */
export type CardApi = {
  notes: Pick<ApiClient['notes'], 'linkPreviews'>;
  attachments: Pick<ApiClient['attachments'], 'get'>;
};

/**
 * 同じファイルを 1 度だけ取り、失敗も含めて使い回す api。本文・コメントのファイルのカードと、持ち主向けの表示できない添付の確認
 * （unavailableFiles）で共有する。読めるかは人ごとに違い、あとから変わるので、1 回の表示（読む画面の 1 要求・1 回のプレビュー）ごとに作る
 */
export function sharingFiles(api: CardApi): CardApi {
  const files = new Map<string, ReturnType<CardApi['attachments']['get']>>();
  return {
    notes: api.notes,
    attachments: {
      get: ({ id }) => {
        const file = files.get(id) ?? api.attachments.get({ id });
        files.set(id, file);
        return file;
      },
    },
  };
}

/** 読めるノートをまとめて取る。ノートの数だけ GET /notes/{id} を呼ばない */
const findNotes = (ids: string[], api: CardApi): Promise<LinkPreview[]> =>
  fetchLinkPreviews(ids, async (chunk) => (await api.notes.linkPreviews({ ids: chunk })).notes);

/** html にボタンなどの名前と外部の動画の枠を入れ、ノートのカードを notes で、外のサイトのリンクのカードを links で、ファイルのカードを api で取って埋める。ノートとファイルは並べて取る */
async function fillCards(
  html: string,
  notes: Promise<LinkPreview[]>,
  api: CardApi,
  words: BodyWords,
  source?: string,
  links?: Promise<LinkCard[]>,
): Promise<string> {
  const [readable, linkCards, withFiles] = await Promise.all([
    notes,
    links ?? [],
    withFileCards(
      fillBodyWords(html, words.body, words.locale),
      (id) => api.attachments.get({ id }),
      words.cards,
      words.locale,
      source,
    ),
  ]);
  const withLinks = fillLinkCards(withFiles, linkCards);
  const withVideos = fillExternalVideos(withLinks, words.cards, words.locale);
  return fillNoteCards(withVideos, new Map(readable.map((note) => [note.id, note])), words.note);
}

/**
 * 公開時（コメントは書いたとき）に変換した HTML に、画面の言語でボタンなどの名前を入れ、ノートとファイルのカードの印を、api で読めるものだけ埋める。
 * 読む画面の本文・コメントと、書く欄のプレビューで同じに使う。links は外のサイトのリンクのカード
 */
export async function withCards(
  html: string,
  api: CardApi,
  words: BodyWords,
  links?: Promise<LinkCard[]>,
): Promise<string> {
  return fillCards(html, findNotes(noteCardIds(html), api), api, words, undefined, links);
}

/**
 * 読む画面の本文。カードを埋め（withCards）、読めた内部リンクに「概要」のボタンを付ける。
 * カードと「概要」のノートは一緒に取る。links は外のサイトのリンクのカード。previews は「概要」を付けたリンク先
 */
export async function withCardsAndPreviews(
  html: string,
  api: CardApi,
  words: BodyWords,
  source?: string,
  links?: Promise<LinkCard[]>,
): Promise<{ html: string; previews: LinkPreview[]; unavailableLinks: UnavailableLink[] }> {
  const linked = linkPreviewIds(html);
  const checked = new Set<string>();
  const notes = fetchLinkPreviews([...noteCardIds(html), ...linked], async (ids) => {
    const response = await api.notes.linkPreviews({ ids });
    for (const id of ids) if (linked.includes(id)) checked.add(id);
    return response.notes;
  });
  const [carded, readable] = await Promise.all([
    fillCards(html, notes, api, words, source, links),
    notes,
  ]);
  const previews = readable.filter((note) => linked.includes(note.id));
  const unavailableLinks: UnavailableLink[] = [];
  return {
    html: addLinkPreviewButtons(carded, previews, words.cards, words.locale, {
      checked,
      unavailable: unavailableLinks,
    }),
    previews,
    unavailableLinks,
  };
}

/**
 * コメントの一覧の、各コメントの HTML のカードを埋める（withCards）。ノートは全部のコメントの分をまとめて取る。
 * 削除の印は HTML を持たないのでそのまま。findLinks は、渡した HTML の外のサイトのリンクのカードを取る
 */
export async function withCommentCards(
  threads: CommentThread[],
  api: CardApi,
  words: BodyWords,
  findLinks: (html: string) => Promise<LinkCard[]>,
): Promise<CommentThread[]> {
  const written = writtenComments(threads);
  const notes = findNotes(
    written.flatMap((comment) => noteCardIds(comment.html)),
    api,
  );
  const links = findLinks(written.map((comment) => comment.html).join(''));
  const carded = async <T extends { html: string }>(c: T): Promise<T> => ({
    ...c,
    html: await fillCards(c.html, notes, api, words, undefined, links),
  });
  return Promise.all(
    threads.map(async (thread) => {
      const replies = await Promise.all(thread.replies.map(carded));
      return thread.deleted
        ? { ...thread, replies: replies as typeof thread.replies }
        : { ...(await carded(thread)), replies };
    }),
  );
}
