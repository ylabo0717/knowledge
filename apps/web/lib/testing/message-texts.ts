export type Messages = { [name: string]: string | Messages };

/** 文言のファイルを「画面.名前」と文言の組に開く */
export const flatten = (messages: Messages, prefix = ''): [string, string][] =>
  Object.entries(messages).flatMap(([name, value]) =>
    typeof value === 'string'
      ? [[prefix + name, value] as [string, string]]
      : flatten(value, `${prefix}${name}.`),
  );

/** 文言のファイルの、すべての文言 */
export const messageTexts = (messages: Messages): string[] =>
  flatten(messages).map(([, text]) => text);
