/**
 * トークンで断った操作を、本人が行える画面のパス。操作は「メソッド 契約のパス」で、先に当たったものを使う。
 * { } の中は、ツールの引数の同じ名前の値で埋める
 */
const SCREENS: readonly [operation: RegExp, screen: string][] = [
  [/^POST \/(notes|preview|attachments\/upload-urls)$/, '/notes/new'],
  [/^PATCH \/notes\/\{id\}$/, '/notes/{id}/edit'],
  [/ \/notes\/\{id\}\/(draft|publish|edit-suggestions)\b/, '/notes/{id}/edit'],
  [/ \/notes\/\{id\}\/revisions\/\{number\}\/restore$/, '/notes/{id}/revisions/{number}'],
  [/ \/notes\/\{id\}\/revisions\b/, '/notes/{id}/revisions'],
  [/ \/(trash|notes\/\{id\}\/restore)$/, '/trash'],
  [/ \/notes\/\{id\}\/pin$/, '/me/notes'],
  [/ \/notes\/\{id\}\/bookmark\/review$/, '/bookmarks'],
  [/ \/notes\/\{id\}/, '/notes/{id}'],
  [/^POST \/books$/, '/books/new'],
  [/^PATCH \/books\/\{id\}$/, '/books/{id}/edit'],
  [/ \/books\/\{id\}/, '/books/{id}'],
  [/ \/tags\/\{tag\}/, '/tags/{tag}'],
  [/ \/users\/\{handle\}/, '/users/{handle}'],
  [/ \/notifications/, '/notifications'],
  [/ \/usage\//, '/admin/usage'],
];

export function screenOf(
  { method, path }: { method?: string | undefined; path?: string | undefined },
  args: Record<string, unknown>,
): string {
  const screen = SCREENS.find(([operation]) => operation.test(`${method} ${path}`))?.[1] ?? '/';
  return screen.replace(/\{(\w+)\}/g, (_, name: string) => encodeURIComponent(String(args[name])));
}
