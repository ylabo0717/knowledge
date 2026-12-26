import type { Note } from './api';

/** 読む画面に出す公開中の版。題・公開範囲・見出し（目次）・本文の HTML・個人の状態は、どれも同じ 1 つの応答のもの */
export type PublishedNote = Note & { html: string };

/**
 * 読む画面に出す版を決める。current は本人の Cookie で取った本文なしのノート（format=none）。
 * 公開ノートは、current の版の HTML を共有のキャッシュ（cached）から出し、ほかは current のまま使う。
 * 非公開ノートと、キャッシュから取れなかったとき（その間に公開し直されて版が食い違った、非公開になった・ゴミ箱に移った）は、
 * 本人の Cookie で本文ごと 1 回だけ取り直し（refetch）、その応答を丸ごと使う。題・目次・本文を別々の版から組み合わせない。
 * 読めなくなっていれば refetch のエラーをそのまま投げ、表示を止める
 */
export async function publishedNote(
  current: Note,
  cached: (revision: number) => Promise<string | null>,
  refetch: () => Promise<Note>,
): Promise<PublishedNote> {
  const html = current.visibility === 'public' ? await cached(current.revision) : null;
  if (html !== null) return { ...current, html };
  const note = await refetch();
  return { ...note, html: note.html ?? '' };
}
