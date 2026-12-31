import { withLf } from '@knowledge/contract';
import { isDefinedError, ORPCError, safe } from '@orpc/client';
import type { Words } from '../i18n/words';
import type { browserApi, NoteComment } from './api';
import type { ApiErrorText } from './api-error-message';
import type { CommentQuote } from './body-quote';
import { requestFailure } from './request-failure';

/** コメントを投稿する API（POST /notes/{id}/comments） */
export type CommentCreate = (
  comment: Parameters<typeof browserApi.comments.create>[0],
) => ReturnType<typeof browserApi.comments.create>;

/** コメントを書き直す API（PATCH /comments/{id}） */
export type CommentUpdate = typeof browserApi.comments.update;

/** 投稿するコメント。返信でなければ parentId は null */
export interface CommentContent {
  noteId: string;
  parentId: string | null;
  body: string;
  /** 本文から選んだ文。選んでいなければ null */
  quote: CommentQuote | null;
}

/** API が保存する形にした本文。改行を LF にそろえ、前後の空白を除く。これを送って応答と比べる */
const storedBody = (written: string) => withLf(written).trim();

/** 中身を文字にし、送った内容どうし、送った内容と応答を比べられるようにする */
const contentKey = ({ parentId, body, quote }: Omit<CommentContent, 'noteId'>) =>
  JSON.stringify([
    parentId,
    body,
    quote && [quote.exact, quote.prefix, quote.suffix, quote.revision, quote.start, quote.strikes],
  ]);

/**
 * 投稿の結果。mismatched は、書けたと返ったが送った内容と違うこと。
 * failed は、断られたか、届いたか分からないこと。message はどちらも書いた人に見せるわけ
 */
export type CommentSent =
  | { kind: 'posted' }
  | { kind: 'mismatched'; message: string }
  | { kind: 'failed'; message: string };

/** コメントを書けなかったわけ。重すぎるときの code はノートの公開と同じだが、文はコメント向けにする */
export const commentErrorText = (
  error: ORPCError<string, unknown>,
  t: Words<'Comments'>,
  errorText: ApiErrorText,
): string =>
  error.defined && error.code === 'BODY_TOO_COMPLEX' ? t('tooComplex') : errorText(error);

/**
 * 1 つの書く欄からコメントを投稿する関数を作る。newKey は Idempotency-Key を発行する。
 * 投稿できたと分かるまで、鍵を内容ごとに覚えて同じ内容は同じ鍵で送り直すので、応答だけを失った投稿も二重にならない
 * （途中でほかの内容を送っても、元の内容に戻せば元の鍵になる）。断られても鍵は替えない。
 * 前の送信の結果が分からないまま送り直しが断られると（ログインが切れたなど）、前の送信で書けていることがあるため
 */
export function commentSender(
  create: CommentCreate,
  newKey: () => string,
  t: Words<'Comments'>,
  errorText: ApiErrorText,
): (content: CommentContent) => Promise<CommentSent> {
  const unsettledKeys = new Map<string, string>();
  return async ({ noteId, parentId, body: written, quote }) => {
    const body = storedBody(written);
    const sent = contentKey({ parentId, body, quote });
    const content = `${noteId} ${sent}`;
    const key = unsettledKeys.get(content) ?? newKey();
    unsettledKeys.set(content, key);
    const { error, data } = await safe(
      create({
        params: { id: noteId },
        headers: { 'idempotency-key': key },
        body: { body, parentId, quote },
      }),
    );
    // 409 は、前の送信で書けていて、そのあとに本人がほかの画面で編集か削除をしたこと
    if (error !== null && !(isDefinedError(error) && error.code === 'CONFLICT')) {
      return {
        kind: 'failed',
        message: requestFailure(error, t('unsettled'), (e) => commentErrorText(e, t, errorText))
          .message,
      };
    }
    unsettledKeys.clear();
    if (data !== undefined && contentKey(data) !== sent) {
      return {
        kind: 'mismatched',
        message: t('mismatched'),
      };
    }
    return { kind: 'posted' };
  };
}

/**
 * 書き直しの結果。conflicted は、編集を始めたあとにほかの画面が書き直していて保存しなかったことで、current はいまのコメント。
 * failed は、断られたか、届いたか分からないこと
 */
export type CommentSaved =
  | { kind: 'saved' }
  | { kind: 'conflicted'; current: NoteComment }
  | { kind: 'failed'; message: string };

/**
 * 1 つの書く欄からコメントを書き直す関数を作る。opened は編集を始めたときに画面に出ていたコメント、messageOf は書けなかったわけを引く関数。
 * もとにしたコメントの版を一緒に送って照合させるので、ほかの画面の編集を知らないうちに消さない。
 * conflicted のあとにもう一度送ると、知らせた current をもとに書き直す
 */
export function commentSaver(
  update: CommentUpdate,
  opened: NoteComment,
  messageOf: (error: unknown) => string,
): (written: string) => Promise<CommentSaved> {
  let baseVersion = opened.version;
  /**
   * 送ったが、書けたか分からない内容。いまの内容が分かったら空にし、ほかの画面の同じ内容を自分の保存と取り違えない。
   * そのあとに遅れて届いた自分の送信は、ほかの画面の編集として知らせる（書いたものは残り、もう一度押せば保存できる）
   */
  const unsettled = new Set<string>();
  const save = async (body: string): Promise<CommentSaved> => {
    const { error, data } = await safe(update({ id: opened.id, body, baseVersion }));
    if (error !== null && !(isDefinedError(error) && error.code === 'CONFLICT')) {
      if (!(error instanceof ORPCError && error.status < 500)) unsettled.add(body);
      return { kind: 'failed', message: messageOf(error) };
    }
    const current = error === null ? data : error.data.current;
    // 改行をそろえる前に書いたコメントは、CRLF のまま返る
    const currentBody = withLf(current.body);
    // 応答だけが届かなかった保存を送り直すと、食い違っても、もう送った内容になっている
    if (currentBody === body) return { kind: 'saved' };
    // いまの内容が自分の前の保存なら、ほかの画面の編集ではないので、それをもとに送り直す
    // 版が二つ以上進んだ場合、ほかの画面で同じ本文に戻した可能性がある。
    const own = error !== null && current.version === baseVersion + 1 && unsettled.has(currentBody);
    baseVersion = current.version;
    unsettled.clear();
    if (own) return save(body);
    return { kind: 'conflicted', current };
  };
  return (written) => save(storedBody(written));
}
