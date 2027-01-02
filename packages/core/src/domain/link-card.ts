import { cutTo } from './note.js';
import { nextRetryAt } from './retry.js';

/**
 * 外のサイトのリンクのカード。公開したノートかコメントに URL だけを書いた行があれば、ジョブ処理がそのページを 1 回読み、
 * 題・説明・画像を URL ごとに保存する。読む人のブラウザーは外のサイトにつながないので、だれが読んだかは相手に伝わらない
 */

/**
 * ページを読めなかったわけの分類。HTTP_ は 200 でない応答の状態、TIMEOUT は時間の上限までに読み終わらない、
 * CONNECTION_FAILED は名前を引けない・つながらない・証明書を確かめられない、ADDRESS_NOT_ALLOWED は公開されていないアドレス、
 * HOST_NOT_ALLOWED は運用者が送信を許していないホスト（OutboundPolicy）、HOST_EXCLUDED は管理者がカードから除いたサイト、
 * NOT_HTML は HTML でない、NO_TITLE は題がない、SAVE_FAILED は読んだものをこちらが保存できない
 */
export type LinkPageFailure =
  | `HTTP_${number}`
  | 'TIMEOUT'
  | 'CONNECTION_FAILED'
  | 'ADDRESS_NOT_ALLOWED'
  | 'HOST_NOT_ALLOWED'
  | 'HOST_EXCLUDED'
  | 'TOO_MANY_REDIRECTS'
  | 'NOT_HTML'
  | 'NO_TITLE'
  | 'SAVE_FAILED';

/** 1 つのノートでカードにする URL の数の上限。本文にいくら書いても、1 回の公開で読みに行くページの数を抑える */
export const LINK_CARD_MAX = 30;
/** 1 つのノートのコメント全体でカードにする URL の数の上限。リンクのあるコメントも、古い順にこの件数までしか見ない。超えた分は、リンクのまま見せる */
export const COMMENT_LINK_CARD_MAX = 100;
/** カードにする URL の長さの上限。DB の索引に収まる長さにする */
const URL_MAX_LENGTH = 2000;
/** カードにする URL。利用者名とパスワード（@ の前）のあるものは除く。変換はどの文字も % の形にするので、ほかの文字の混ざるものは普通のリンクではない */
const CARD_URL = /^https?:\/\/[!-~]+$/i;
const TITLE_MAX_LENGTH = 200;
const DESCRIPTION_MAX_LENGTH = 300;

/** URL のホストの名前。スキーム・ポート・大文字と小文字・末尾のドットの違いを除く。利用者名があれば付いたまま（@ を含む） */
export const urlHost = (url: string): string =>
  /^https?:\/\/([^/?#\\]*?)\.?(?::\d*)?(?:[/?#\\]|$)/.exec(url.toLowerCase())?.[1] ?? '';

/**
 * カードを引く鍵にする URL。カードにできない URL なら null。
 * ページの中の位置（#）は、読むページが同じなので落とす。webOrigin（このサービス自身）は、ログインの画面しか読めないので、http や :443 を付けて書いても除く
 */
export function linkCardUrl(href: string, webOrigin: string): string | null {
  const [url = ''] = href.split('#', 1);
  const host = urlHost(url);
  if (!CARD_URL.test(url) || url.length > URL_MAX_LENGTH) return null;
  return host.includes('@') || host === urlHost(webOrigin) ? null : url;
}

/** Web の標準の URL。中核の型にはないので、使う分だけを書く */
declare const URL: { canParse(url: string): boolean; new (url: string): { hostname: string } };

/**
 * 管理者がカードから除いたサイト（hosts のどれかか、そのサブドメイン）の URL か。urlHost ではなく、つなぐときと同じ読み方でホストを取り出す。
 * 文字のまま比べると、http://%65xample.com/ のような書き方で漏れる
 */
export function isExcludedLink(url: string, hosts: readonly string[]): boolean {
  if (!URL.canParse(url)) return false;
  const host = new URL(url).hostname.replace(/\.$/, '');
  return hosts.some((excluded) => host === excluded || host.endsWith(`.${excluded}`));
}

/** 公開時の変換（packages/markdown）が書く印の始まり */
export const LINK_CARD_SLOT = '<p class="link-card-slot">';
const SLOT = new RegExp(`${LINK_CARD_SLOT}<a href="([^"]*)">[^<]*</a></p>`, 'g');

/** 変換した HTML の属性の値を、書いた文字に戻す。変換が参照にするのは記号だけで、どれも 16 進の番号で書く（& は &#x26;、' は &#x27;） */
const unescapeAttribute = (value: string): string =>
  value.replace(/&#x([0-9a-f]+);/gi, (_, code: string) =>
    String.fromCodePoint(Number.parseInt(code, 16)),
  );

/** 変換した HTML の中の、カードにする URL（重複なし、出現順）。先頭の max 件まで */
export function linkCardUrlsIn(html: string, webOrigin: string, max = LINK_CARD_MAX): string[] {
  const urls = new Set<string>();
  for (const [, href = ''] of html.matchAll(SLOT)) {
    const url = linkCardUrl(unescapeAttribute(href), webOrigin);
    if (url !== null) urls.add(url);
    if (urls.size === max) break;
  }
  return [...urls];
}

/** 続けて失敗した回数ごとの、次に読み直すまでの待ち時間（分）。使い切ったらあきらめ、次に公開したときにまた試す */
const RETRY_MINUTES = [10, 60, 360];
/** 転送先か画像が除いたサイトにあるページを、次に読み直すまでの時間。管理者が除くのをやめるまで続くので、途中のサイトに何度もつながない長さにする */
const EXCLUDED_RETRY_MS = 24 * 60 * 60_000;

/** 待てば読めるかもしれない失敗か */
export const isTemporary = (reason: LinkPageFailure): boolean =>
  reason === 'TIMEOUT' ||
  reason === 'CONNECTION_FAILED' ||
  reason === 'SAVE_FAILED' ||
  reason === 'HOST_EXCLUDED' ||
  reason === 'HTTP_429' ||
  reason.startsWith('HTTP_5');

/** 続けて attempts 回失敗したページを、次に読み直す時刻。もう読まないなら null */
export const nextLinkPageAttemptAt = (
  reason: LinkPageFailure,
  attempts: number,
  now: Date,
): Date | null => {
  if (reason === 'HOST_EXCLUDED') return new Date(now.getTime() + EXCLUDED_RETRY_MS);
  return isTemporary(reason) ? nextRetryAt(RETRY_MINUTES, attempts, now) : null;
};

/** 読んだカードを使い続ける期間。過ぎたものは、そのリンクを書いたノートを次に公開したときに読み直す */
const FRESH_MS = 30 * 24 * 60 * 60_000;

/** これより前に読んだカードは古い */
export const staleLinkCardsBefore = (now: Date): Date => new Date(now.getTime() - FRESH_MS);

/** 相手のページの文字を、カードの 1 項目にする。何も残らなければ null */
function cardText(text: string | null, maxLength: number): string | null {
  const line = (text ?? '')
    // 制御文字（改行などの空白のほか）と、まわりの文字の向きまで変える記号は、表示を崩せるので除く
    .replace(/(?!\s)\p{Cc}|[\u202a-\u202e\u2066-\u2069]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
  return line === '' ? null : cutTo(line, maxLength);
}

export const linkCardTitle = (text: string | null) => cardText(text, TITLE_MAX_LENGTH);
export const linkCardDescription = (text: string | null) => cardText(text, DESCRIPTION_MAX_LENGTH);
