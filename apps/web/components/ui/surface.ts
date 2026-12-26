/**
 * ボタンや欄のそばに浮かぶ面（メニュー・ポップオーバー・選択の一覧・候補の一覧）に共通の見た目。
 * 狭い・低い画面や大きな文字でも画面に収め、収まらない分は中だけを縦に送る（下の項目まで届く）。
 * --available-height は、UI SDK が面に付ける、画面の端までの高さ
 */
export const popupSurface =
  'z-20 box-border max-h-(--available-height) max-w-[calc(100vw-2rem)] overflow-y-auto overscroll-contain rounded-card border border-border bg-bg text-fg';

/** ひと続きの切り替え（タブ、利用状況の画面と単位）の地。1 段に収まらなければ折り返す */
export const segments = 'inline-flex w-fit flex-wrap gap-1 rounded-card bg-dim-bg p-1';
