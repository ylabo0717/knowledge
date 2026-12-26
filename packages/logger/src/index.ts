import {
  ansiColorFormatter,
  type ContextLocalStorage,
  configureSync,
  getConsoleSink,
  jsonLinesFormatter,
} from '@logtape/logtape';
import { withoutValues } from './without-values.ts';

/**
 * 画面（ブラウザー・サーバー）、API、ジョブ処理のどこからでも同じ書き方で使うロガー。
 * 呼び出す側は実行環境を気にせず `getLogger(['api', 'notes']).info('...', { ... })` と書く。
 * 書き出し先と形式は、各プロセスの入口で一度だけ呼ぶ `setupLogger()` が実行環境から決める。
 */
export { getLogger, type Logger, withContext } from '@logtape/logtape';

/**
 * サーバーの本番は 1 件 1 行の JSON（コンテナのログ収集向け）、開発は色付きの文字列、
 * ブラウザーは値をオブジェクトのまま開発者ツールに渡す。サーバーでは、エラーに入った利用者の値（SQL の引数など）を書かない。本番は info 以上だけを書き出す。
 * 開発中の再読み込みで何度呼ばれても、前の設定を置き換えるだけで出力は重ならない。
 * contextLocalStorage を渡すと、withContext の中で書いたログすべてに、その値（リクエスト ID など）を付ける。
 * このファイルはブラウザーでも読むので、Node.js の AsyncLocalStorage は渡す側が作る。
 */
export function setupLogger({
  contextLocalStorage,
}: {
  contextLocalStorage?: ContextLocalStorage<Record<string, unknown>>;
} = {}): void {
  const production = process.env.NODE_ENV === 'production';
  const browser = 'window' in globalThis;
  const formatter = browser ? undefined : production ? jsonLinesFormatter : ansiColorFormatter;

  configureSync({
    reset: true,
    ...(contextLocalStorage && { contextLocalStorage }),
    sinks: {
      // ブラウザーの出力は本人の端末にしか残らないので、元のエラーのまま渡す
      console: formatter ? withoutValues(getConsoleSink({ formatter })) : getConsoleSink(),
    },
    loggers: [
      { category: [], lowestLevel: production ? 'info' : 'debug', sinks: ['console'] },
      // LogTape 自身の案内は警告以上だけにし、ルートの出力と重ねない
      {
        category: ['logtape', 'meta'],
        lowestLevel: 'warning',
        sinks: ['console'],
        parentSinks: 'override',
      },
    ],
  });
}
