import type { Messages, NamespaceKeys, NestedKeyOf, useTranslations } from 'next-intl';

/**
 * 名前 N の文言を引く関数。画面の部品は useTranslations（ブラウザーと、async でないサーバーの部品）か getTranslations（async の部品）で取り、
 * 部品の外の関数（lib/）には引数で渡す
 */
export type Words<N extends NamespaceKeys<Messages, NestedKeyOf<Messages>>> = ReturnType<
  typeof useTranslations<N>
>;
