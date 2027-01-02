import { isDefinedError, ORPCError, safe } from '@orpc/client';
import type { SiteSettings } from './api';

/**
 * 設定の保存の結果。conflicted は、開いたあとにほかの画面が変えていて保存しなかったことで、current はいまの設定。
 * failed は、断られたか、届いたか分からないこと
 */
export type SettingsSaved<S> =
  | { kind: 'saved'; settings: S }
  | { kind: 'conflicted'; current: S }
  | { kind: 'failed'; error: unknown };

/** 全体設定を、比べられる 1 つの文字列にする */
export const settingsKey = ({
  timeZone,
  defaultEditorMode,
  searchParaphrases,
  fileMaxMib,
  uploadQuotaGib,
  showProfileEmail,
  linkCards,
  linkCardExcludedHosts,
}: SiteSettings) =>
  JSON.stringify([
    timeZone,
    defaultEditorMode,
    searchParaphrases,
    fileMaxMib,
    uploadQuotaGib,
    showProfileEmail,
    linkCards,
    linkCardExcludedHosts,
  ]);

/**
 * 1 つのフォームから管理画面の設定（全体設定・ログインの設定）を保存する関数を作る。opened は開いたときの設定で、keyOf は変えられる値を
 * 比べられる 1 つの文字列にする。もとにした設定を一緒に送って照合させるので、ほかの管理者の変更を知らないうちに消さない。
 * conflicted のあとにもう一度送ると、知らせた current をもとに保存する
 */
export function settingsSaver<Input, S extends Input>(
  update: (input: Input & { base: Input }) => Promise<S>,
  keyOf: (settings: Input) => string,
  opened: S,
): (settings: Input) => Promise<SettingsSaved<S>> {
  let base = opened;
  /**
   * 送ったが、保存できたか分からない設定。いまの設定が分かったら空にし、ほかの管理者の同じ設定を自分の保存と取り違えない。
   * そのあとに遅れて届いた自分の送信は、ほかの画面の変更として知らせる（書いたものは残り、もう一度押せば保存できる）
   */
  const unsettled = new Set<string>();
  const save = async (settings: Input): Promise<SettingsSaved<S>> => {
    const { error, data } = await safe(update({ ...settings, base }));
    if (error === null) {
      base = data;
      unsettled.clear();
      return { kind: 'saved', settings: data };
    }
    if (!(isDefinedError(error) && (error as ORPCError<string, unknown>).code === 'CONFLICT')) {
      if (!(error instanceof ORPCError && error.status < 500)) unsettled.add(keyOf(settings));
      return { kind: 'failed', error };
    }
    // どの設定の契約でも、CONFLICT の data は、いまの設定を持つ
    base = (error as ORPCError<'CONFLICT', { current: S }>).data.current;
    // いまの設定が自分の前の保存なら、ほかの画面の変更ではないので、それをもとに送り直す
    const own = unsettled.has(keyOf(base));
    unsettled.clear();
    if (own) return save(settings);
    return { kind: 'conflicted', current: base };
  };
  return save;
}
