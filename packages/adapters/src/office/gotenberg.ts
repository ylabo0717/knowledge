import type { OfficeConversion, OfficeConverter, PreviewableContentType } from '@knowledge/core';
import { type Env, httpUrlFromEnv } from '../env.js';
import { realTimers, type Timers } from '../timers.js';

/**
 * 1 件の変換の時間の上限（ミリ秒）。変換のサーバー（Gotenberg）の API_TIMEOUT は、これより長くする
 * （短いと、時間のかかるファイルが 503 になり、サーバーが混んでいるときと見分けられず、変換し直し続ける）
 */
export const OFFICE_CONVERT_TIMEOUT_MS = 60_000;

/** 変換のサーバーは、送ったファイル名の拡張子で種類を見分ける */
const EXTENSIONS: Record<PreviewableContentType, string> = {
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'application/msword': 'doc',
  'application/vnd.ms-powerpoint': 'ppt',
};

/** そのファイルを変換できないときに返る状態。400 は LibreOffice が開けない（壊れているか、パスワードが掛かっている）とき、500 は途中で落ちるなど原因が分からないとき、422 はメモリーが足りないとき */
const UNCONVERTIBLE = new Set([400, 422, 500]);

/** つながったあとに接続が切れたときの、fetch の失敗の原因（cause.code） */
const DROPPED = new Set(['UND_ERR_SOCKET', 'ECONNRESET', 'EPIPE']);

/** ファイルを送ったあとに接続が切れたか。大きなファイルでメモリーを使い切って変換のサーバーごと落ちたときや、変換の途中でサーバーを入れ替えたときに起きる（つながらないときは含めない） */
function isDropped(error: unknown): boolean {
  const cause = error instanceof Error ? error.cause : undefined;
  return cause instanceof Error && 'code' in cause && DROPPED.has(String(cause.code));
}

/** 環境変数（OFFICE_CONVERTER_URL）の設定。Gotenberg の起点の URL（例 http://gotenberg:3000） */
export const officeConverterUrlFromEnv = (env: Env) => httpUrlFromEnv(env, 'OFFICE_CONVERTER_URL');

/**
 * Gotenberg（LibreOffice を HTTP で呼べるようにしたサーバー）の POST /forms/libreoffice/convert で PDF に変換する。
 * 信用できないファイルを LibreOffice で開くので、乗っ取られても DB とストレージの鍵に届かないよう、ジョブ処理とは別のコンテナで動かす。
 * 失敗の文には応答の本文を入れない（文書の中身をログに残さない）
 */
export class GotenbergOfficeConverter implements OfficeConverter {
  private readonly endpoint: string;

  constructor(
    url: string,
    private readonly timers: Timers = realTimers,
  ) {
    this.endpoint = `${url.replace(/\/+$/, '')}/forms/libreoffice/convert`;
  }

  async toPdf(bytes: Uint8Array, contentType: PreviewableContentType): Promise<OfficeConversion> {
    const form = new FormData();
    // ストレージから読んだ中身は SharedArrayBuffer でない
    const file = new Blob([bytes as Uint8Array<ArrayBuffer>], { type: contentType });
    form.append('files', file, `file.${EXTENSIONS[contentType]}`);
    // 渡さないと、スライドの和文と英数字の間に PowerPoint にはないすき間が入り、枠の中の改行の位置が変わる（9.16 で確認）
    form.append('locale', 'ja-JP');
    const controller = new AbortController();
    const timer = this.timers.setTimeout(() => controller.abort(), OFFICE_CONVERT_TIMEOUT_MS);
    try {
      const response = await fetch(this.endpoint, {
        method: 'POST',
        body: form,
        signal: controller.signal,
      });
      if (response.ok) {
        return { kind: 'converted', pdf: new Uint8Array(await response.arrayBuffer()) };
      }
      await response.body?.cancel();
      if (UNCONVERTIBLE.has(response.status)) return { kind: 'unconvertible' };
      throw new Error(`Office ファイルの変換のサーバーが ${response.status} を返した`);
    } catch (error) {
      if (controller.signal.aborted || isDropped(error)) return { kind: 'interrupted' };
      throw error;
    } finally {
      this.timers.clearTimeout(timer);
    }
  }
}
