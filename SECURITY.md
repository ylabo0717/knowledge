# セキュリティ / Security

## 脆弱性を見つけたら

公開の issue には書かず、このリポジトリの「Security」タブの「Report a vulnerability」から、非公開で知らせてください。再現の手順、影響する版、起こりうる影響を書いてもらえると助かります。

- 直すのは最新の版だけです。古い版には修正を出しません
- できるだけ早く確かめますが、返信や修正の期限は約束できません
- 直した版を出したあとに、内容を公開します

次のものは、報告の対象になりません。

- 動かしている環境の設定の問題（証明書、`.env` の値の管理、サーバーの OS の更新など）
- 使っているライブラリの既知の脆弱性で、knowledge への影響が分からないもの
- 下の「知ったうえで受け入れていること」

## 何を、だれから守るか

設計とレビューで、守る範囲を決めるときの前提です。

守るもの:

- 非公開のノート、指定した人だけのノート、下書き、ゴミ箱のノートと、それらの添付ファイル。中身だけでなく、題や、あること自体も、読めない人に知らせない（例外は下の `GET /changes`）
- ログインのコード、セッション、API トークンと、画面で設定したパスワードなどの秘密の値
- 書いた内容。失わず、ほかの人に書き換えさせない

想定する相手:

- **ログインしていない人**: ネットワークから届くところには、何でも送ってくる。ログインの前に届く口では、秘密の値を返さず、大きな処理もさせない
- **ログインした人**: ふつうの利用者だが、他人のノートを読もうとしたり、スクリプトを仕込んだ本文やファイルを投稿したりするかもしれない。権限は、画面ではなく API で確かめる
- **API トークンを持つ AI エージェント**: ノートに書かれた指示にだまされるかもしれない。トークンでできることは、発行した人の権限のうち、選んだ範囲までにする。管理者が発行しても、他人の非公開ノートを読むなど管理者の権限は使えない（利用状況の統計を読む `usage:read` だけは例外）

信頼するもの:

- サーバー、データベース、ストレージ、`.env` を扱える運用者。運用者からデータを隠す仕組みはない
- 管理者。他人の公開範囲の限られたノートも、画面からなら読める。読んだことは監査ログに残る。下書きとゴミ箱のノートは、管理者でも読めない。管理画面で決める Webhook と推論サーバーの送り先は、運用者が `OUTBOUND_ALLOWED_HOSTS` で限れる（初期値は限らない）
- 設定した ID プロバイダー、SMTP サーバー、埋め込みのサーバー

Office ファイルの変換サーバー（`gotenberg`）と、添付ファイルの中身を読むサーバー（`reader`）は信頼しません。投稿されたファイルに乗っ取られうるものとして切り離し、データベースにも、ストレージの鍵にも、外のネットワークにも届かないようにしています。ただし、乗っ取られると、そのあとに開く添付ファイル（非公開のノートのものも含む）の中身を読まれ、プレビューの PDF・表紙・検索に使う文字を書き換えられ（読んだ中身を、別のファイルの文字に混ぜて攻撃者に渡すこともできます）、通知や検索の更新も含むジョブ処理全体を止められます。

## 知ったうえで受け入れていること

- 投稿された HTML は、画面から切り離した枠の中でスクリプトごと動く。読む人のセッションとほかのノートには届かないが、WebRTC、リンクの先読み、読む人の操作で開く新しいタブを使えば、その HTML の中身と、読んだ人の接続元を外へ送れる。投稿できるのはログインした人だけで、だれが投稿したかが残る
- 投稿された HTML は、決めた CDN（`apps/api/src/html-frame.ts` の `CDN_ORIGINS`）のスクリプト・スタイル・フォントを読み込める。CDN が改ざんされると、上と同じやり方で、その HTML の中身と読んだ人の接続元を外へ送れる。改ざんされていなくても、CDN の運営者には読んだ人の接続元が伝わる（どのページかは伝えない）
- 上の 2 つを受け入れないなら、運用者が `HTML_ATTACHMENT_SCRIPTS=false` で、スクリプトと外からの読み込みを止められる（初期値は動かす）
- 動画の位置情報などは保存するときに除くが、機器が独自の形で映像のデータに混ぜたものは見分けられず残ることがある。撮った場所を知られたくない動画は、書き出し直してから添付する
- `ADMIN_EMAILS` にあるアドレスは、許していないドメインでもログインのコードを頼めるので、応答の違いから、そのアドレスが入っているかが分かる。ログインには、そのアドレスに届いたコードが要る
- `GET /changes` は、読めなくなったノートを写しから消せるように、公開範囲・読める人・共同編集者を変えたか、ゴミ箱に出し入れしたノートのうち、いま読めないものの ID と変わった日時を返す。はじめから読めなかったノートのものも含む。題と本文は返さない
- ログインの方法ごとの限りは、[deploy/README.md](./deploy/README.md) の「ログインの限り」に書いている

## Reporting a vulnerability

Please do not open a public issue. Use "Report a vulnerability" under this repository's "Security" tab to report it privately. Steps to reproduce, the affected version and the possible impact all help.

- Only the latest release gets fixes.
- We look into reports as soon as we can, but we do not promise a response or a fix by any deadline.
- We publish the details after a fixed release is out.

Misconfigured deployments, known vulnerabilities in dependencies with no shown impact on knowledge, and the accepted risks below are out of scope.

## What we protect, and from whom

These assumptions set the scope of design and review.

What we protect:

- Private notes, notes shared with specific people, drafts and notes in the trash, with their attachments. People who cannot read a note should not learn its title or even that it exists (`GET /changes`, below, is the exception).
- Sign-in codes, sessions, API tokens, and secrets entered in the settings screens, such as passwords.
- What people wrote. It must not be lost, or changed by someone without permission.

Who we defend against:

- **People who are not signed in** can send anything to whatever the network lets them reach. Endpoints that work before sign-in must not return secrets or do heavy work.
- **Signed-in users** are mostly ordinary users, but may try to read other people's notes or post text and files that carry scripts. The API checks permissions, not the screens.
- **AI agents holding an API token** may be fooled by instructions written in a note. A token can do only what its scopes allow within its owner's permissions, and an administrator's token carries no administrator rights, such as reading private notes (`usage:read`, which reads usage statistics, is the only exception).

What we trust:

- Operators who can access the server, database, storage and `.env`. Nothing hides data from them.
- Administrators. From the screens they can read other people's restricted and private notes, and each read is recorded in the audit log. They cannot read other people's drafts or notes in the trash. Operators can limit where the webhooks and the embedding server that administrators configure may point, with `OUTBOUND_ALLOWED_HOSTS` (no limit by default).
- The configured identity provider, SMTP server and embedding server.

We do not trust the Office file converter (`gotenberg`) or the attachment reader (`reader`). An uploaded file might compromise them, so they run isolated, with no access to the database, storage credentials or outside networks. A compromised one could still read the attachments it opens afterwards, including those of private notes, alter their preview PDFs, covers and searchable text (which can pass what it read to the attacker inside another file's text), and stop all background jobs, including notifications and search updates.

## Accepted risks

- Posted HTML runs with its scripts in a sandboxed frame. It cannot reach the reader's session or other notes, but it can send its own content and the reader's IP address to an outside server through WebRTC, link preloading, or a new tab opened by the reader's click. Only signed-in users can post, and the author is recorded.
- Posted HTML can load scripts, styles and fonts from a fixed list of CDNs (`CDN_ORIGINS` in `apps/api/src/html-frame.ts`). A compromised CDN could send out the HTML's content and the reader's IP address in the same way. Even without a compromise, the CDN operator sees the reader's IP address, but not which page was open.
- The operator can rule out both of the above with `HTML_ATTACHMENT_SCRIPTS=false`, which stops scripts and outside loading in posted HTML. Scripts run by default.
- Location and other metadata are removed from videos when they are saved, but data that some devices mix into the media stream in their own format may remain. Re-export a video before attaching it if the location must stay private.
- Addresses in `ADMIN_EMAILS` can request a sign-in code even outside the allowed domains, so the response reveals whether an address is listed. Signing in still needs the code sent to that address.
- `GET /changes` returns the IDs and change times of notes the caller cannot read, when their visibility, readers or co-editors changed or they were moved to or from the trash, so that copies can be deleted. This can include notes the caller could never read. It does not return titles or bodies.
- The limits of each sign-in method are listed under 「ログインの限り」 in [deploy/README.md](./deploy/README.md) (Japanese).
