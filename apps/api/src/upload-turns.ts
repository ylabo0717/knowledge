import { FairTurns } from '@knowledge/adapters';
import { IMAGE_MAX_BYTES } from '@knowledge/contract';

/** multipart の区切りとヘッダーの分 */
export const MULTIPART_OVERHEAD_BYTES = 64 * 1024;

/** 画像の上限までなら、人数分が重なってもメモリーに収まる */
export const SMALL_BYTES = IMAGE_MAX_BYTES + MULTIPART_OVERHEAD_BYTES;

/**
 * アップロードの本文は、種類を見分けて位置情報を除くまで全体をメモリーに置くので、同時に読む数を限る。
 * ログインやトークン、一時 URL はいくつでも作れるので、だれのものか分かってから、人ごとに数える。
 * 大きなファイルは、みんなの合計も限る。小さなファイルはその順番に入れず、だれかが遅い回線で大きなファイルを送っていても待たせない
 */
export class UploadTurns {
  private readonly each = new FairTurns<string>(Number.POSITIVE_INFINITY, 3);
  private readonly large = new FairTurns<string>(4, 2);

  /** 順番が来るまで待って work（本文を読んで保存する）を動かす。bytes は本文の長さで、分からなければ大きいとみなす */
  run<T>(userId: string, bytes: number | null, work: () => Promise<T>): Promise<T> {
    return this.each.run(userId, () =>
      bytes !== null && bytes <= SMALL_BYTES ? work() : this.large.run(userId, work),
    );
  }
}
