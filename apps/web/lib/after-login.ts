/** ログインしたあとに開くパス。表示名をまだ決めていなければ、戻り先（next）の前に初回の画面へ寄る */
export function afterLoginPath(me: { profileConfirmed: boolean }, next: string): string {
  return me.profileConfirmed ? next : `/welcome?next=${encodeURIComponent(next)}`;
}
