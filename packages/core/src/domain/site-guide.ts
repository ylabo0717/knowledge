import type { AttachmentWriter } from './attachment.js';
import type { Locale } from './locale.js';

/**
 * 「このサイトについて」のひな形（Markdown）。使う場所によらずそのまま読める内容だけを書く。
 * 題はページの見出しに出すので、ここには書かない
 */
export const SITE_GUIDE_TEMPLATES: Record<Locale, string> = {
  ja: `knowledge は知っていることをノートに書いて、みんなで読むためのサービスです。

## 目的

- 一度調べたことを、ほかの人が調べ直さなくて済むようにします
- 決めたことの理由や経緯を残し、あとから来た人にも分かるようにします

## 書いてほしいこと

- 作業の手順と、うまくいかなかったこと
- 決めたことと、その理由
- よく聞かれる質問と、その答え

短いメモや書きかけの内容でも大丈夫です。公開したあとでも直せるので、気軽に書いてみてください。

## 書かないこと

次の内容は書かないようにお願いします。

- パスワードや API キーなどの秘密情報
- 本人の了承を得ていない個人情報
- ノートを読める人に見せてはいけない情報

「非公開」のノートも管理者は読めるので、ご注意ください。

## お互いに気持ちよく使うために

- 役に立ったノートには「いいね」を押しましょう
- 間違いや古い情報に気づいたら、コメントで教えてください
- 意見は内容に対して書き、書いた人を責めないようにしましょう

## 困ったとき

操作に迷ったら、[使い方](/help)を読んでみてください。このページを読んでも分からない点は、遠慮なく管理者に聞いてください。
`,
  en: `knowledge is a place to write down what you know in notes and share it with everyone.

## Purpose

- Save others from researching what someone has already figured out
- Keep the reasons and background behind decisions, so people who join later can understand them

## What to write

- How to do a task, and what didn't work
- Decisions, and the reasons behind them
- Common questions and their answers

Short notes and unfinished ideas are welcome. You can edit a note after you publish it, so feel free to just start writing.

## What not to write

Leave these out of your notes:

- Passwords, API keys, and other secrets
- Personal information without that person's consent
- Anything that the people who can read the note shouldn't see

Keep in mind that admins can read "Private" notes too.

## Working well together

- If a note helped you, select "Like" to let the author know
- If you notice a mistake or outdated information, let the author know in a comment
- Comment on the content, and don't blame the person who wrote it

## If you need help

If you're not sure how to do something, take a look at [Help](/help). If this page doesn't answer your question, feel free to ask an admin.
`,
};

/** 管理者が書いた案内の、1 つの言語の分 */
export interface SiteGuideText {
  markdown: string;
  /** 保存したときに変換した HTML */
  html: string;
  /** 変えた日時（ISO 8601）。設定は JSON で保存するので、文字列で持つ */
  updatedAt: string;
}

/** 使い始めた人に、最初に読んでもらうノートか本 */
export interface StartHere {
  kind: 'note' | 'book';
  id: string;
}

/** 管理者が書いた案内。ひな形のままの言語は texts に入れず、ひな形をあとで直したときに、直したものを使う */
export interface SiteGuide {
  texts: Partial<Record<Locale, SiteGuideText>>;
  /**
   * 本文に書き入れたことのあるファイルと、書き入れた人。上げた人が自分で書き入れたファイルだけを、ログインした人に読ませる（ノートと同じ）。
   * 本文から外しても残す。ほかの管理者が貼り直したときに、また読めるようにするため（いま使うものは siteGuideFiles）
   */
  files: AttachmentWriter[];
  /** 選んだあとに、消したり公開範囲を狭めたりできるので、そのまま見せない（startHereFor） */
  startHere?: StartHere;
}
