import type { EditorState, TransactionSpec } from '@codemirror/state';
import type { Locale } from 'next-intl';
import { z } from 'zod';
import drawio from '../drawio.json';
import { bodyImages } from './body-images';
import { filesTarget } from './file-paste';
import { startDiagramRedraw, startImageUploads } from './pending-images';

/**
 * 書く画面で描く図。図のエディターは draw.io で、切り離した枠（iframe）の中で動き、
 * 文字の JSON のやり取り（draw.io の embed の proto=json）だけでつなぐ。図は編集用のデータの入った SVG 1 つの添付として本文に入れる。
 * 表示用と編集用を分けると片方だけが替わりうる。PNG に入れた編集用のデータは、位置情報などを除くときに消える
 */

/**
 * 枠で開く図のエディター。offline と stealth で外部のサービスを使わせず、保存と終了のボタンはこの画面のものを使うので出さない。
 * もとの「ファイル」「編集」などのメニューがそろった見た目（kennedy）で、画面の言語にする
 */
export const diagramEditorUrl = (locale: Locale) =>
  `/drawio/${drawio.version}/index.html?${new URLSearchParams({
    // index.html も 1 年間キャッシュされるので、古い CSP の応答を使わないように URL を変える
    cspVersion: '2',
    embed: '1',
    proto: 'json',
    offline: '1',
    stealth: '1',
    lang: locale,
    ui: 'kennedy',
    libraries: '1',
    noSaveBtn: '1',
    noExitBtn: '1',
  })}`;

const SVG_DATA_URL = 'data:image/svg+xml;base64,';

/** 図のエディターからの知らせのうち、使うもの */
const diagramMessage = z.discriminatedUnion('event', [
  /** 図を受け取れるようになった */
  z.object({ event: z.literal('init') }),
  /** 図が変わった。xml はいまの図の編集用のデータで、そのまま開き直せる（DiagramRequest の load） */
  z.object({ event: z.literal('autosave'), xml: z.string() }),
  /** Ctrl+S を押した */
  z.object({ event: z.literal('save') }),
  /** 頼んだ書き出しができた */
  z.object({ event: z.literal('export'), data: z.string().startsWith(SVG_DATA_URL) }),
]);
export type DiagramMessage = z.infer<typeof diagramMessage>;

/** 枠から届いた知らせを読む。使わない知らせと、形の違うものは null */
export function readDiagramMessage(data: unknown): DiagramMessage | null {
  if (typeof data !== 'string') return null;
  try {
    return diagramMessage.safeParse(JSON.parse(data)).data ?? null;
  } catch {
    return null;
  }
}

/** 図のエディターへの頼み */
export type DiagramRequest =
  /** 図を開く。xml は編集用のデータ（diagramXml）か、空の図なら空文字。autosave で、変わるたびに知らせてもらう */
  | { action: 'load'; autosave: 1; xml: string }
  /** 打っている途中の文字を図に入れる。変われば autosave が届く */
  | { action: 'resetEditor' }
  /** 編集用のデータの入った SVG にする */
  | { action: 'export'; format: 'xmlsvg' };

/** 書き出した図（data: URL）をアップロードするファイルにする */
export function diagramFile(dataUrl: string, filename: string): File {
  const binary = atob(dataUrl.slice(SVG_DATA_URL.length));
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  return new File([bytes], filename, { type: 'image/svg+xml' });
}

/**
 * 図の SVG から編集用のデータを取り出す。なければ（図でなければ）null。
 * SVG の data: URL のまま渡すと、図のエディターが文字を二重に解いて、ページの名前の日本語が壊れる（draw.io 33.0.8 で確認）
 */
export const diagramXml = (svg: string): string | null =>
  new DOMParser().parseFromString(svg, 'image/svg+xml').documentElement.getAttribute('content');

/** 本文の画像の URL のうち、描き直せる図のもの。画像として受け付ける SVG は図だけなので、拡張子で見分けられる */
const DIAGRAM_URL = /^\/files\/[^/]+\/[^/?#]+\.svg$/i;

/** 本文の from〜to にある、描き直せる図 */
export const diagramImages = (state: EditorState, from: number, to: number) =>
  bodyImages(state, from, to, DIAGRAM_URL);

/**
 * 描いた図を送り終えるまで待ち始める変更。描き直したとき（replaced がもとの図の URL）は、本文にあるもとの図と替えるために待つ。
 * 新しい図と、描いている間にもとの図が本文から消えたときは、選んだファイルと同じく、selection（図のエディターを開いたときのカーソルの場所。
 * 本文を触っていなければ null で、末尾）で待つ
 */
export function startDiagramUpload(
  state: EditorState,
  key: string,
  replaced: string | null,
  selection: { from: number; to: number } | null,
): TransactionSpec {
  const redraw = replaced === null ? null : startDiagramRedraw(state, key, replaced);
  if (redraw !== null) return redraw;
  const { at, to, prefix } = filesTarget(state, selection);
  return startImageUploads([key], at, to, 'input', prefix);
}
