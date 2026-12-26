import { ORPCError } from '@orpc/client';
import { describe, expect, it } from 'vitest';
import { wordsIn } from '../i18n/testing';
import { FILE_CARD_MAX } from './file-cards';
import { markUnavailableImages, unavailableFiles } from './unavailable-files';

const t = wordsIn('BodyCards');

const id = (n: number) => `0190c3a2-1111-7000-8000-${String(n).padStart(12, '0')}`;
const notFound = () =>
  new ORPCError('ATTACHMENT_NOT_FOUND', { message: 'ファイルが見つかりません' });
/** missing にある ID は 404、それ以外は読めるとする API */
const findWithout =
  (...missing: string[]) =>
  async (fileId: string) => {
    if (missing.includes(fileId)) throw notFound();
    return { id: fileId };
  };

describe('unavailableFiles', () => {
  it('本文の画像・リンク・カードの印が使うファイルのうち、読めないもの（ATTACHMENT_NOT_FOUND）を、本文に書いた名前（URL のファイル名を戻したもの）で出現順に返す', async () => {
    const html =
      `<p><img src="/files/${id(1)}/%E5%9B%B3.png" alt="図"></p>` +
      `<p class="file-card-slot"><a href="/files/${id(2)}/%E8%B3%87%E6%96%99.pdf">資料.pdf</a></p>` +
      `<p>文の中の <a href="/files/${id(3)}/memo.txt">メモ</a></p>`;

    expect(await unavailableFiles(html, findWithout(id(3), id(1)))).toEqual([
      { id: id(1), name: '図.png' },
      { id: id(3), name: 'memo.txt' },
    ]);
    expect(await unavailableFiles(html, findWithout())).toEqual([]);
  });

  it('同じファイルは 1 回だけ確かめ、最初に書いた名前で返す。/files の外のリンクと画像は見ない', async () => {
    const asked: string[] = [];
    const html =
      `<img src="/files/${id(1)}/a.png" alt=""><a href="/files/${id(1)}/b.png">b</a>` +
      `<a href="/notes/${id(2)}">ノート</a><img src="https://example.com/files/${id(3)}/c.png" alt="">`;

    const found = await unavailableFiles(html, async (fileId) => {
      asked.push(fileId);
      throw notFound();
    });
    expect(found).toEqual([{ id: id(1), name: 'a.png' }]);
    expect(asked).toEqual([id(1)]);
  });

  it('通信の失敗などほかのエラーは、読めないと決めつけずに数えない', async () => {
    const html = `<img src="/files/${id(1)}/a.png" alt=""><img src="/files/${id(2)}/b.png" alt="">`;
    const found = await unavailableFiles(html, async (fileId) => {
      if (fileId === id(1)) throw new TypeError('fetch failed');
      throw new ORPCError('INTERNAL_SERVER_ERROR');
    });
    expect(found).toEqual([]);
  });

  it(`確かめるのは先頭の ${FILE_CARD_MAX} 件まで`, async () => {
    const ids = Array.from({ length: FILE_CARD_MAX + 1 }, (_, i) => id(i + 1));
    const html = ids.map((fileId) => `<img src="/files/${fileId}/x.png" alt="">`).join('');
    const found = await unavailableFiles(html, findWithout(...ids));
    expect(found.map((file) => file.id)).toEqual(ids.slice(0, FILE_CARD_MAX));
  });
});

describe('markUnavailableImages', () => {
  const unavailable = [{ id: id(1), name: '構成<図>.png' }];

  it('読めない添付の画像を「表示できない画像」の印に置き換える。前に開いた画像をブラウザーが覚えていても見せない。元の src は data-src に残す（横に並べたときの位置の対応に使う）', () => {
    const html =
      `<p><img src="/files/${id(1)}/a.png" alt="a > b"></p>` +
      `<p><a href="/files/${id(1)}/a.png"><img src="/files/${id(1)}/a.png" alt=""></a></p>`;

    expect(markUnavailableImages(html, unavailable, t, 'ja')).toBe(
      `<p><span class="unavailable-image" lang="ja" data-src="/files/${id(1)}/a.png" role="img" aria-label="表示できない画像 構成&lt;図&gt;.png">表示できない画像「構成&lt;図&gt;.png」</span></p>` +
        `<p><a href="/files/${id(1)}/a.png"><span class="unavailable-image" lang="ja" data-src="/files/${id(1)}/a.png" role="img" aria-label="表示できない画像 構成&lt;図&gt;.png">表示できない画像「構成&lt;図&gt;.png」</span></a></p>`,
    );
  });

  it('読める添付の画像とほかの画像はそのまま', () => {
    const html = `<p><img src="/files/${id(2)}/b.png" alt="b"><img src="https://example.com/c.png" alt=""></p>`;
    expect(markUnavailableImages(html, unavailable, t, 'ja')).toBe(html);
    expect(markUnavailableImages(html, [], t, 'ja')).toBe(html);
  });
});
