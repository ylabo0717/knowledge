/** document.cookie の並びから、名前の合う Cookie の値を取り出す。なければ undefined */
export function cookieValue(documentCookie: string, name: string): string | undefined {
  const prefix = `${name}=`;
  return documentCookie
    .split('; ')
    .find((item) => item.startsWith(prefix))
    ?.slice(prefix.length);
}
