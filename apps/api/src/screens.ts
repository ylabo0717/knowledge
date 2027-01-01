/**
 * 権限の足りないトークンで断った操作を、本人が行える画面のパス。操作は「メソッド 契約のパス」で、先に当たったものを使う。
 * { } の中は、ツールの引数の同じ名前の値で埋める
 */
const SCREENS: readonly [operation: RegExp, screen: string][] = [
  [/^POST \/(notes|preview)$/, '/notes/new'],
  // 公開範囲・共同編集者・「情報が古い」の印・ゴミ箱への移動は、読む画面になく、書く画面だけにある
  [/^(PATCH|DELETE) \/notes\/\{id\}$/, '/notes/{id}/edit'],
  [
    /^(PATCH|POST|PUT|DELETE) \/notes\/\{id\}\/(draft|publish|visibility|readers|co-editors|status)\b/,
    '/notes/{id}/edit',
  ],
  [/^POST \/notes\/\{id\}\/revisions\/\{number\}\/restore$/, '/notes/{id}/revisions/{number}'],
  [/^POST \/notes\/\{id\}\/restore$/, '/trash'],
  [/^(PUT|DELETE) \/notes\/\{id\}\/pin$/, '/me/notes'],
  [/^PUT \/notes\/\{id\}\/bookmark\/review$/, '/bookmarks'],
  [/^(POST|PUT|DELETE) \/notes\/\{id\}\//, '/notes/{id}'],
  [/^POST \/books$/, '/books/new'],
  [/^PATCH \/books\/\{id\}$/, '/books/{id}/edit'],
  [/^DELETE \/books\/\{id\}$/, '/books/{id}'],
  [/^(PUT|DELETE) \/tags\/\{tag\}\//, '/tags/{tag}'],
  [/^(PUT|DELETE) \/users\/\{handle\}\//, '/users/{handle}'],
  [/^POST \/notifications\//, '/notifications'],
  [/^GET \/usage\//, '/admin/usage'],
];

/** SCREENS にない操作では undefined。どのノートのコメントか分からない操作のように画面が決まらないものと、読むためだけのものの多くは載せていない */
export function screenOf(
  { method, path }: { method?: string | undefined; path?: string | undefined },
  args: object,
): string | undefined {
  const screen = SCREENS.find(([operation]) => operation.test(`${method} ${path}`))?.[1];
  return screen?.replace(/\{(\w+)\}/g, (_, name: string) =>
    encodeURIComponent(String((args as Record<string, unknown>)[name])),
  );
}
