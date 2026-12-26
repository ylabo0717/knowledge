import type { ToRichText } from './paste-commands';
import type { richMarkdown } from './rich-markdown';

/**
 * 書式つきの貼り付けの変換（lib/rich-markdown.ts）を、書く画面が開いたあとに読み込む。貼り付けのたびに待たせないよう先に読み、
 * 大きいので、書かない人に出す画面（読む画面のコメントの欄を開かないとき）と、書く画面が開くまでの通信には入れない
 */

let convert: typeof richMarkdown | null = null;
let loading = false;

/** ブラウザーの手が空いたら変換を読み込む。読み込めなければ（圏外など）、次に呼んだときに読み直す */
export function prepareRichPaste(): void {
  if (loading) return;
  loading = true;
  const load = () =>
    import('./rich-markdown').then(
      (module) => {
        convert = module.richMarkdown;
      },
      () => {
        loading = false;
      },
    );
  // Safari は requestIdleCallback を持たない
  if (typeof requestIdleCallback === 'function') requestIdleCallback(load);
  else setTimeout(load);
}

/** 貼り付けた HTML を Markdown にする。変換を読み込む前は、文字のまま貼らせる */
export const toRichText: ToRichText = (html, text) =>
  convert?.(html, text, window.location.origin) ?? null;
