import { toStorableText, withLf } from '@knowledge/contract';
import { type InferClientErrorUnion, isDefinedError, ORPCError, safe } from '@orpc/client';
import type { ApiClient, Book } from './api';

/** 画面で決める本の中身 */
export interface BookContent {
  title: string;
  emoji: string | null;
  description: string;
  visibility: Book['visibility'];
  /** 入れるノートと見出し。読む順 */
  outline: (NonNullable<Book['outline']>[number] & { revision?: number | undefined })[];
}

export type BooksApi = Pick<ApiClient['books'], 'create' | 'update'>;

/**
 * 保存の結果。changed は、ほかの画面が先に変えていて保存しなかったか、送った内容と違う内容が残っていること。
 * unavailable は、入れられないノートがあって保存しなかったこと
 */
export type BookSaved =
  | { kind: 'saved'; id: string }
  | { kind: 'changed' }
  | { kind: 'unavailable'; noteIds: string[] }
  | { kind: 'failed'; error: Error };

/** API が保存する形にした中身。これを送って応答と比べる */
const stored = (content: BookContent): BookContent => ({
  ...content,
  title: toStorableText(content.title).trim(),
  description: withLf(toStorableText(content.description)),
  outline: content.outline.map((entry) =>
    entry.kind === 'heading' ? { ...entry, title: toStorableText(entry.title).trim() } : entry,
  ),
});

/** 送った内容どうし、送った内容と応答を比べられるようにする。項目の順に頼らず、値だけを並べる */
const contentKey = ({
  title,
  emoji,
  description,
  visibility,
  outline,
}: Omit<BookContent, 'outline'> & Pick<Book, 'outline'>) =>
  JSON.stringify([
    title,
    emoji,
    description,
    visibility,
    outline?.map((entry) => [entry.kind, entry.kind === 'heading' ? entry.title : entry.id]),
  ]);

/**
 * 本を保存する save と、最後に保存まで済んだ章の ID を返す savedNoteIds を用意する。
 * opened は開いたときの本（新しく作るなら null）、writer は書いている人のユーザー ID、
 * newKey は Idempotency-Key を発行する。
 * 応答だけを失った保存のあとに内容を変えて保存しても、自分の前の保存をほかの画面の変更と取り違えず、本を 2 冊にしない。
 * 作れたか分からない本は、まず同じ鍵と初回の内容で送り直し、作れたと分かってから更新で送る。
 * 作成はいつも非公開で送り、公開の本にするのは続けて送る更新。送り直しのあいだに非公開へ変えた本を、初回の内容の公開の本として見せない
 */
export function bookSaver(
  api: BooksApi,
  opened: Pick<Book, 'id' | 'version' | 'noteIds'> | null,
  writer: string,
  newKey: () => string,
) {
  const context = { context: { writer } };
  let base = opened;
  // 公開のための仮作成では、更新先だけを覚える。公開できるまで章の照合を続ける。
  let saved = opened;
  /** 送ったが、作れたか分からない本 */
  let unsettledBook: { key: string; body: BookContent } | null = null;
  /** 送ったが、書けたか分からない更新の内容。いまの内容が分かったら空にする */
  const unsettledUpdates = new Set<string>();

  async function create(body: BookContent): Promise<BookSaved> {
    const first: BookContent = { ...body, visibility: 'private' };
    const sending = unsettledBook ?? { key: newKey(), body: first };
    unsettledBook = sending;
    const { error, data } = await safe(
      api.create({ headers: { 'idempotency-key': sending.key }, body: sending.body }, context),
    );
    const resending = contentKey(sending.body) !== contentKey(first);
    if (error === null) {
      base = data;
      unsettledBook = null;
      const made = settled(data, sending.body);
      if (made.kind !== 'saved' || contentKey(sending.body) === contentKey(body)) return made;
      return update(data, body);
    }
    if (isDefinedError(error) && error.code === 'CONFLICT')
      return settled(error.data.current, body);
    // 中身が原因で断られた内容の本は、前の送信でも作れていない
    if (error instanceof ORPCError && (error.status === 400 || error.status === 422)) {
      unsettledBook = null;
      if (resending) return create(body);
    }
    return failure(error);
  }

  async function update(
    { id, version }: Pick<Book, 'id' | 'version'>,
    body: BookContent,
  ): Promise<BookSaved> {
    const { error, data } = await safe(
      api.update({ params: { id }, headers: { 'if-match': String(version) }, body }, context),
    );
    if (error !== null && !(isDefinedError(error) && error.code === 'CONFLICT')) {
      if (!(error instanceof ORPCError && error.status < 500)) {
        unsettledUpdates.add(contentKey(body));
      }
      return failure(error);
    }
    const current = error === null ? data : error.data.current;
    const own = error !== null && unsettledUpdates.has(contentKey(current));
    unsettledUpdates.clear();
    const result = settled(current, body);
    if (result.kind === 'saved' || own) base = current;
    // いまの内容が自分の前の保存なら、ほかの画面の変更ではないので、それをもとに送り直す
    return own && result.kind === 'changed' ? update(current, body) : result;
  }

  async function save(written: BookContent): Promise<BookSaved> {
    const body = stored(written);
    const result = await (base === null ? create(body) : update(base, body));
    if (result.kind === 'saved') saved = base;
    return result;
  }

  return { save, savedNoteIds: (): readonly string[] => saved?.noteIds ?? [] };
}

/** いまの本が送った内容になっていれば、保存できたとみなす */
const settled = (current: Book, body: BookContent): BookSaved =>
  contentKey(current) === contentKey(body)
    ? { kind: 'saved', id: current.id }
    : { kind: 'changed' };

const failure = (error: InferClientErrorUnion<BooksApi>): BookSaved =>
  isDefinedError(error) && error.code === 'BOOK_NOTES_UNAVAILABLE'
    ? { kind: 'unavailable', noteIds: error.data.noteIds }
    : { kind: 'failed', error };
