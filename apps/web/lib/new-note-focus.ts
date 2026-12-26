/**
 * 新しいノートの書く画面を開いたときに、本文にカーソルを置くか。
 * PC では「書く」を押してすぐ本文を打てるようにし、戻る・進むとスマートフォンではカーソル（とキーボード）を奪わない
 */

/** Navigation API のうち、いまのページに来た操作を知るのに使うもの */
interface NavigationEvents {
  readonly activation: { readonly navigationType: NavigationType } | null;
  addEventListener(
    type: 'navigate',
    listener: (event: { readonly navigationType: NavigationType }) => void,
  ): void;
}

/** いまのページに来た操作と、ヘッダーの「書く」で開いたことを伝える口 */
export interface Arrival {
  /** いまのページに来た操作。分からなければ null */
  current(): NavigationType | null;
  /**
   * ヘッダーの「書く」で新しい原稿を開いた。リンクで移ったのと同じに数える。
   * 新しいノートの画面から押すと、Next.js は移る前の URL のまま原稿を作り直すか、同じ URL への移動を replace にするため、Navigation API には push が届かない
   */
  opened(): void;
}

/**
 * いまのページに来た操作（リンク・読み込み直し・置き換え・戻る / 進む）を答える口を返す。画面の中で移るまでは、ページを開いた操作。
 * Next.js は画面の中で移るたび（戻る・進むも）、移ったあとに history.replaceState で URL を整えるので、replace の移動は数えない
 */
export function watchArrival(navigation: NavigationEvents): Arrival {
  let moved: NavigationType | null = null;
  navigation.addEventListener('navigate', (event) => {
    if (event.navigationType !== 'replace') moved = event.navigationType;
  });
  return {
    current: () => moved ?? navigation.activation?.navigationType ?? null,
    opened: () => {
      moved = 'push';
    },
  };
}

/**
 * 本文にカーソルを置くか。PC（細かく指せるポインター）で、戻る・進むでなく開いたときだけ置く。
 * 戻る・進むは前に見ていた所へ戻るだけなので置かない。指で触る端末は、キーボードが出て画面が隠れるので置かない。
 * 来た操作が分からない（Navigation API がない）ときも、奪わないほうに倒して置かない
 */
export const focusesBodyOnOpen = (arrival: NavigationType | null, finePointer: boolean): boolean =>
  finePointer && arrival !== null && arrival !== 'traverse';
