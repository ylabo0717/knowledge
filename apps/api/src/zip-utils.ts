/**
 * ZIP に入れるファイルの数の上限。client-zip は件数だけが多いときに ZIP64 の印を書かず、65,536 件からは件数の合わない
 * 読めない ZIP になる
 */
export const MAX_FILES = 65_535;

/**
 * ZIP に入れる日時。ZIP の日時は時差を持たず、client-zip はサーバーの時間帯の時計（getHours など）で書く。夏時間のある
 * 時間帯には存在しない時刻があり、Date をずらすだけでは合わないので、時計の値として日本時間を返す
 */
export class TokyoClock extends Date {
  private readonly shifted = new Date(this.getTime() + 9 * 60 * 60 * 1000);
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
