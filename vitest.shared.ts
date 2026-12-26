/**
 * 各パッケージの vitest.config.ts が共有するテストの設定。
 * 結果に関わるので、turbo.json の globalDependencies に入れてある
 */

/** 上限は止まったテストを見つけるためだけに使う。既定の 5 秒は、CPU を分け合う CI で重いテストが届きうる */
export const timeouts = { testTimeout: 30_000, hookTimeout: 30_000 };

/**
 * 読み込んだモジュールをテストのファイル間で使い回す。ファイルごとに読み込み直すと、CI のテスト時間の多くをそれに使う。
 * 使い回すと、差し替えたままの環境変数・グローバル・関数がほかのファイルに漏れるので、テストごとに戻す。
 * vi.mock で差し替えたモジュールは戻せないので、vi.mock を使うテストには使わない
 */
export const reuseModules = {
  isolate: false,
  unstubEnvs: true,
  unstubGlobals: true,
  restoreMocks: true,
};
