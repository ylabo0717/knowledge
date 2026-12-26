/**
 * 押したボタンが描き直しで作り直されるとき（行が別の組に移るなど）に、新しいボタンへフォーカスを戻すための覚え。
 * 作り直されなければ（行がほかのページへ移った）忘れ、あとで同じボタンが出てもフォーカスを奪わない
 */
export function createRefocus() {
  let wanted: string | null = null;
  return {
    /** id のボタンが作り直されたら、フォーカスを戻す */
    want(id: string): void {
      wanted = id;
    },
    /** id のボタンが描かれた。フォーカスを戻すなら true */
    take(id: string): boolean {
      if (wanted !== id) return false;
      wanted = null;
      return true;
    },
    /** id のボタンが消えた。React は同じ描画で消す後始末をすべて済ませてから、続けて新しいボタンの effect を動かすので、それを待って忘れる */
    gone(id: string): void {
      queueMicrotask(() => {
        if (wanted === id) wanted = null;
      });
    },
  };
}
