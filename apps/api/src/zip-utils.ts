import { wallClock } from '@knowledge/core';

/**
 * ZIP に入れるファイルの数の上限。client-zip は件数だけが多いときに ZIP64 の印を書かず、65,536 件からは件数の合わない
 * 読めない ZIP になる
 */
export const MAX_FILES = 65_535;

/**
 * ZIP に入れる日時。ZIP の日時は時差を持たず、client-zip はサーバーの時間帯の時計（getHours など）で書く。夏時間のある
 * 時間帯には存在しない時刻があり、Date をずらすだけでは合わないので、時計の値として timeZone のものを返す
 */
export class ZipClock extends Date {
  private readonly shifted: Date;
  constructor(at: Date, timeZone: string) {
    super(at);
    this.shifted = wallClock(at, timeZone);
  }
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

// 原稿の読み直しや同名の推測をせず、実際に書き出した ID と相対パスだけを残す。上限ちょうどなら原稿と添付を優先する。
export function noteIndex(documents: readonly { id: string; path: string }[], count: number) {
  if (documents.length < 2 || count >= MAX_FILES) return null;
  return documents.map(({ id, path }) => `- \`/notes/${id}\` [\`${path}\`](./${path})`).join('\n');
}
