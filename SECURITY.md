# セキュリティ / Security

[English](#if-you-find-a-vulnerability)

## 脆弱性を見つけたら

「Security」→「Report a vulnerability」から**非公開で報告してください**。公開の Issue には投稿しないでください。再現手順、対象バージョン、起こりうる影響をお知らせいただけると調査に役立ちます。

- 修正の対象は最新バージョンのみです。旧バージョン向けの修正は提供しません。
- 報告内容はできるだけ早く確認しますが、返信や修正の期限はお約束できません。
- 修正を含むバージョンのリリース後に、脆弱性の詳細を公開します。

次の項目は報告の対象外です。

- 証明書や `.env` の値の管理、サーバーの OS の更新など、運用環境の設定や管理に関する問題
- 使用しているライブラリの既知の脆弱性のうち、knowledge への影響が明らかでないもの
- [受け入れているリスク](#受け入れているリスク)に記載した事項

## 保護する情報と想定する脅威

knowledge の設計とレビューでは、次の前提に基づいて保護の範囲を決めています。

**保護する情報**

- 非公開のノート、指定した人だけに公開したノート、下書き、ゴミ箱内のノートと、それぞれの添付ファイルを保護します。閲覧権限のない人には本文やタイトルに加え、ノートの存在自体も知らせません。例外は[後述の `GET /changes`](#受け入れているリスク) です。
- ログインコード、セッション、API トークン、設定画面で入力したパスワードなどの秘密情報を保護します。
- 利用者が書いた内容の消失や、権限のない人による書き換えを防ぎます。

**想定する脅威と対策**

- ネットワーク経由でアクセスできるエンドポイントには、ログインしていない人も任意のリクエストを送れます。認証なしで利用できるエンドポイントでは秘密情報を返さず、負荷の高い処理も実行しません。
- ログイン済みの利用者が他人のノートを読もうとしたり、スクリプトを埋め込んだ本文やファイルを投稿したりする可能性があります。アクセス権限は API で確認します。
- ノートに書いた URL のページをサーバーが読みに行くため、利用者が内部ネットワークのアドレスを書く可能性があります。接続先は、リダイレクト先も含めて公開されたインターネットのアドレスに限ります。URL は相手のサイトに届くので、秘密の値を含む URL を、それだけの行に書かないでください。
- AI エージェントはノート内の指示に従い、意図しない操作をするおそれがあります。API トークンで使えるのは発行者が自分の権限から選んだ範囲だけです。管理者権限は利用統計の読み取り（`usage:read`）を除き使えません。管理者の操作は、AI エージェントが依頼し、管理者本人が画面で対象を確認して許可したときだけ、本人のログインで 1 回実行されます。設定のパスワードやシークレットは依頼に入れられず、管理者がその画面で入力します。

**信頼する人とサービス**

- 運用者はサーバー、データベース、ストレージ、`.env` にアクセスできます。運用者からデータを隠す仕組みはありません。
- 管理者は画面で他人の非公開・限定公開ノートを読めます。閲覧は毎回監査ログに残ります。下書きとゴミ箱内のノートは読めません。運用者は `OUTBOUND_ALLOWED_HOSTS` で、管理者が設定する Webhook と推論サーバーの送信先と、サーバーが読みに行くリンク先を制限できます（初期設定は無制限）。
- knowledge に設定した ID プロバイダー、SMTP サーバー、埋め込みベクトルを生成する推論サーバーを信頼します。

Office ファイルを変換する `gotenberg` と添付ファイルを読み取る `reader` は信頼しません。投稿されたファイルによって乗っ取られる可能性があるため、両サービスを隔離し、データベース、ストレージの認証情報、外部ネットワークにアクセスできないようにしています。

それでも、攻撃者は乗っ取ったサービスがその後に開く添付ファイルの内容を読み取れます。非公開ノートの添付ファイルも対象です。攻撃者はプレビュー用の PDF、表紙、小さくした写真、検索用のテキストを書き換えたり、読み取った内容を、別のファイルのこれらに混ぜて入手したりできます。通知や検索インデックスの更新を含むすべてのバックグラウンドジョブを停止させることもできます。

## 受け入れているリスク

- 添付した HTML のスクリプトは画面から隔離したフレーム内で動作します。閲覧者のセッションやほかのノートにはアクセスできませんが、WebRTC、リンクの先読み、閲覧者の操作で開く新しいタブ、`EXTERNAL_VIDEO_ORIGINS` のサイトへのフレーム内の移動を通じて、HTML の内容と閲覧者の IP アドレスを外部に送信できます。HTML を投稿できるのはログイン済みの利用者だけで、投稿者の記録が残ります。
- 添付した HTML は `apps/api/src/html-frame.ts` の `CDN_ORIGINS` に指定した CDN からスクリプト、スタイル、フォントを読み込めます。CDN が改ざんされると、同じ方法で HTML の内容と閲覧者の IP アドレスが外部に送信される可能性があります。改ざんがなくても CDN の運営者には閲覧者の IP アドレスが伝わります。どのページを閲覧したかは伝わりません。
- この 2 つのリスクを避けるには、運用者が `HTML_ATTACHMENT_SCRIPTS=false` を設定し、添付した HTML でのスクリプトの実行と外部からの読み込みを無効にします。初期設定ではスクリプトが実行されます。
- 本文に載せた YouTube と SharePoint の動画は、閲覧者がボタンを押したときだけ、そのサイトのプレーヤーをフレームに読み込みます。サイトの運営者には閲覧者の IP アドレスと knowledge のオリジンが伝わりますが、どのノートを閲覧したかは伝わりません。フレームに入れられるサイトは `packages/contract/src/index.ts` の `EXTERNAL_VIDEO_ORIGINS` に限られます。
- 動画の保存時に位置情報などのメタデータを削除します。ただし、撮影機器が独自の形式で映像データに埋め込んだ情報は識別できずに残ることがあります。撮影場所を知られたくない場合は、動画を書き出し直してから添付してください。
- 許可されたドメイン以外のメールアドレスでも、`ADMIN_EMAILS` に登録されていればログインコードの送信をリクエストできます。このときの応答の違いから、そのアドレスが登録されているかどうかが分かります。ログインにはそのアドレスに届いたコードが必要です。
- `GET /changes` は、閲覧できなくなったノートのコピーを削除できるように、現在閲覧権限のないノートの ID と変更日時を返します。対象は公開範囲、閲覧者、共同編集者が変わったノートと、ゴミ箱に移動したりゴミ箱から戻したりしたノートです。最初から閲覧権限がなかったノートも含まれます。タイトルと本文は返しません。
- 各ログイン方法にはそれぞれ制約があります。詳しくは運用ガイドの[ログイン方法の制約と注意点](./deploy/README.md#ログイン方法の制約と注意点)を参照してください。

## If You Find a Vulnerability

Please select "Report a vulnerability" on the "Security" tab of this repository and **report it privately**. Do not post it to a public Issue. Providing reproduction steps, affected versions, and potential impacts will help our investigation.

- Fixes are provided only for the latest version. We do not offer fixes for older versions.
- We will review reported contents as soon as possible, but we cannot promise a deadline for replies or fixes.
- Details of the vulnerability will be disclosed after a version containing the fix is released.

The following items are out of scope for reporting:

- Issues related to operational environment settings and management, such as managing certificates or `.env` values, and updating the server OS
- Known vulnerabilities in the libraries used whose impact on knowledge is not clear
- Items listed in [Accepted Risks](#accepted-risks)

## Information to Protect and Assumed Threats

In the design and review of knowledge, the scope of protection is determined based on the following assumptions.

**Information to Protect**

- Protect private notes, notes shared only with specified people, drafts, notes in the trash, and their respective attachments. People without viewing permission will not be informed of the existence of the note itself, in addition to the body and title. The exception is [`GET /changes` described later](#accepted-risks).
- Protect secret information such as login codes, sessions, API tokens, and passwords entered on the settings screen.
- Prevent loss of content written by users and unauthorized rewriting by people without permission.

**Assumed Threats and Countermeasures**

- Anyone, including unauthenticated users, can send arbitrary requests to endpoints accessible via the network. Endpoints that can be used without authentication do not return secret information and do not execute high-load processing.
- Logged-in users may attempt to read other people's notes, or post body text or files with embedded scripts. Access permissions are verified by the API.
- The server reads pages at URLs written in notes, so users may write addresses on internal networks. Connections, including redirect destinations, are limited to public internet addresses. The URL reaches the linked site, so do not put a URL containing a secret value on a line by itself.
- AI agents with API tokens may perform unintended operations following instructions within a note. Operations executable with a token are limited to the scope selected at the time of issuance within the issuer's permissions. Even for tokens issued by an administrator, administrator permissions such as reading other people's private notes cannot be used. The sole exception is `usage:read`, which reads usage statistics. An agent can file a request for an administrator operation, but it runs only after the administrator checks the target on the screen and approves it, once, with that administrator's own login. Passwords and secrets for settings cannot be included in a request; the administrator enters them on that screen.

**Trusted People and Services**

- Operators have access to the server, database, storage, and `.env`. There is no mechanism to hide data from the operator.
- Administrators can view other people's private notes and notes with limited visibility from the screen. An audit log entry is recorded every time they view them. Even administrators cannot view other people's drafts or notes in the trash. Operators can use `OUTBOUND_ALLOWED_HOSTS` to restrict webhook and inference server destinations set by administrators, as well as linked pages that the server reads. By default, there are no restrictions.
- The ID provider, SMTP server, and inference server for generating embeddings configured in knowledge are trusted.

`gotenberg`, which converts Office files, and `reader`, which reads attachments, are not trusted. Since they could be compromised by posted files, both services are isolated so they cannot access the database, storage credentials, or external networks.

Even so, an attacker can read the contents of attachments subsequently opened by a compromised service. Attachments of private notes are also subject to this. Attackers can rewrite PDFs for preview, covers, resized photos, and text for search, or obtain read content by mixing it into any of these for another file. They can also stop all background jobs, including notifications and search index updates.

## Accepted Risks

- Scripts in attached HTML run within a frame isolated from the screen. Although they cannot access the viewer's session or other notes, they can send the HTML content and the viewer's IP address externally via WebRTC, link prefetching, or new tabs opened by viewer operations. Only logged-in users can post HTML, and a record of the poster remains.
- Attached HTML can load scripts, styles, and fonts from CDNs specified in `CDN_ORIGINS` of `apps/api/src/html-frame.ts`. If a CDN is tampered with, the HTML content and the viewer's IP address might be sent externally in the same way. Even without tampering, the viewer's IP address will be transmitted to the CDN operator. Which page was viewed will not be transmitted.
- To avoid these two risks, operators can set `HTML_ATTACHMENT_SCRIPTS=false` to disable script execution and external loading in attached HTML. By default, scripts are executed.
- Metadata such as location information is removed when saving videos. However, information embedded in video data by recording devices in proprietary formats may remain unidentified. If you do not want the recording location to be known, please re-export the video before attaching it.
- Email addresses that do not belong to allowed domains can still request login codes if registered in `ADMIN_EMAILS`. Therefore, the presence or absence of address registration can be known from the difference in responses. To log in, a code sent to that address is required.
- `GET /changes` returns the IDs and updated dates/times of notes that currently do not have viewing permission, so that copies of notes that are no longer viewable can be deleted. The scope includes notes whose visibility, viewers, or co-editors have changed, and notes moved to or restored from the trash. Notes that did not have viewing permission from the beginning are also included. Titles and body text are not returned.
- Each login method has its own limitations. For details, refer to [Login Restrictions and Risks](./deploy/README.en.md#login-restrictions-and-risks) in the operations guide.
