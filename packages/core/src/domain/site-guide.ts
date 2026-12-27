import type { Locale } from './locale.js';

/**
 * 「このサイトについて」のひな形（Markdown）。使う場所によらずそのまま読める内容だけを書く。
 * 題はページの見出しに出すので、ここには書かない
 */
export const SITE_GUIDE_TEMPLATES: Record<Locale, string> = {
  ja: `knowledge は、知っていることをノートに書いて、みんなで読むためのサービスです。

## 目的

- 一度調べたことを、ほかの人が調べ直さなくて済むようにする
- 決めたことの理由や経緯を残し、あとから来た人にも分かるようにする

## 書いてほしいこと

- 作業の手順と、うまくいかなかったこと
- 決めたことと、その理由
- よく聞かれる質問と、その答え

短いメモや、書きかけの内容でもかまいません。公開したあとでも直せます。

## 書かないこと

- パスワードや API キーなどの秘密情報
- 本人の了承を得ていない個人情報
- ノートを読める人に見せてはいけない情報

「非公開」のノートも、管理者は読めます。

## お互いに気持ちよく使うために

- 役に立ったノートには「いいね」を押す
- 間違いや古い情報に気づいたら、コメントで知らせる
- 意見は内容に対して書き、書いた人を責めない

## 困ったとき

操作に迷ったら、[使い方](/help)を読んでください。このページを読んでも分からない点は、管理者に聞いてください。
`,
  en: `knowledge is a place to write down what you know in notes and share it with everyone.

## Purpose

- Save others from researching what someone has already figured out
- Keep the reasons and background behind decisions, so people who join later can understand them

## What to write

- How to do a task, and what didn't work
- Decisions, and the reasons behind them
- Common questions and their answers

Short notes and unfinished ideas are welcome. You can edit a note after you publish it.

## What not to write

- Passwords, API keys, and other secrets
- Personal information without that person's consent
- Anything that the people who can read the note shouldn't see

Admins can read "Private" notes too.

## Working well together

- Select "Like" on notes that helped you
- If you notice a mistake or outdated information, leave a comment
- Comment on the content, and don't blame the person who wrote it

## If you need help

If you're not sure how to do something, see [Help](/help). If this page doesn't answer your question, ask your administrator.
`,
};
