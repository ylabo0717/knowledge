/**
 * 読む画面の本文の表示（文字の大きさ・行間・本文の幅）。読む人が自分の端末で選び、本文の見た目だけを変える。
 * 段と並びはこの表が正本で（見せる名前は文言の ReadingSettings）、画面の選択肢も Cookie の読み書きもこの表から作る。値（em や行の高さ）は globals.css が持つ。
 * 標準は選んでいない状態で、本文はブラウザー（OS）の文字の大きさのまま、行間 1.85、面の幅いっぱいに組む
 */
export const readingChoices = {
  size: ['small', 'standard', 'large', 'xlarge'],
  leading: ['tight', 'standard', 'loose'],
  width: ['standard', 'narrow'],
} as const;

type Choices = typeof readingChoices;
export type ReadingKey = keyof Choices;
export type ReadingSettings = { [K in ReadingKey]: Choices[K][number] };

export const readingKeys = Object.keys(readingChoices) as ReadingKey[];

export const defaultReadingSettings: ReadingSettings = {
  size: 'standard',
  leading: 'standard',
  width: 'standard',
};

/**
 * 表示を残す Cookie の名前。画面のサーバーが読む画面を描くときに読み、初めの描画から選んだ表示で出す
 * （localStorage だと読み込んだあとに組み直り、URL の節へ移った位置がずれる）。
 * 前の名前 knowledge-reading はパスが /notes で、残っていると新しい値より先に読まれるので、名前を変えて読まない
 */
export const READING_COOKIE = 'knowledge-reading-view';

const isOption = <K extends ReadingKey>(
  key: K,
  value: string | null,
): value is ReadingSettings[K] =>
  value !== null && (readingChoices[key] as readonly string[]).includes(value);

/** Cookie の値から読む。ない・知らない値の項目は標準にする */
export function parseReadingSettings(value: string | undefined): ReadingSettings {
  const params = new URLSearchParams(value ?? '');
  const settings = { ...defaultReadingSettings };
  for (const key of readingKeys) {
    const raw = params.get(key);
    if (isOption(key, raw)) Object.assign(settings, { [key]: raw });
  }
  return settings;
}

/** Cookie の値（size=large&leading=loose&width=narrow）。値は表の英字の名前だけなので、Cookie に入れられる文字に収まる */
export function readingCookieValue(settings: ReadingSettings): string {
  return new URLSearchParams(readingKeys.map((key) => [key, settings[key]])).toString();
}

export function isDefaultReading(settings: ReadingSettings): boolean {
  return readingKeys.every((key) => settings[key] === defaultReadingSettings[key]);
}

const ONE_YEAR = 60 * 60 * 24 * 365;

/**
 * document.cookie に書く文字列。1 年残す。
 * 読むのは読む画面だけでも Path は /。Chrome の document.cookie は、画面の中で移っても初めに読み込んだページのパスで Cookie を選ぶので、
 * /notes に絞ると、トップなどからリンクで開いたノートでは書いた値を読み戻せない
 * 既定（どれも標準）なら Cookie を消して、選んでいない状態に戻す
 */
export function readingCookie(settings: ReadingSettings, secure: boolean): string {
  const value = isDefaultReading(settings) ? '' : readingCookieValue(settings);
  const maxAge = value === '' ? 0 : ONE_YEAR;
  return `${READING_COOKIE}=${value}; Path=/; Max-Age=${maxAge}; SameSite=Lax${secure ? '; Secure' : ''}`;
}
