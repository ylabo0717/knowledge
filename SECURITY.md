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
- 持ち主が下書きの確認を頼んだ人は、頼んだ時点の下書きの写しと、その写しが使う添付ファイルだけを読めます。その後の変更と変更履歴は読めません。頼むのを取り消すか、ノートをゴミ箱に移すか、持ち主が代わると、写しも読めなくなります。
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

## 外部との通信

knowledge は、利用者の情報も利用状況も開発側に送りません。外部と通信するのは次の場合だけです。

**サーバーから送るもの**

| 相手                                                                                      | 通信するとき                                                                                                       | 送る内容                                                                                                 | 初期設定と止め方                                                                                     |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| 設定した SMTP サーバー                                                                    | ログインコードや通知のメールを送るとき                                                                             | 宛先のアドレス、メールの件名と本文。通知にはノートのタイトルや、ノートとコメントの抜粋が入る             | SMTP サーバーを設定するまで送らない                                                                  |
| 設定した ID プロバイダー                                                                  | SSO でログインや本人確認をするときと、管理者が接続を確かめるとき                                                   | 本人の確認に必要な値                                                                                     | SSO を設定するまで送らない                                                                           |
| 設定した Webhook の送信先                                                                 | ノートに変更があったときと、Webhook を登録した直後                                                                 | 変更があったこと、日時、変更の通し番号。通し番号は非公開のノートの変更でも増える。ノートの内容は含まない | Webhook を登録するまで送らない                                                                       |
| 設定した推論サーバー                                                                      | 意味検索の索引を作るとき、検索するとき、管理者が接続を確かめるとき                                                 | ノートと添付ファイルのタイトル・ファイル名・本文、検索語                                                 | 推論サーバーを設定するまで送らない                                                                   |
| 監視用のマシンに設定した SMTP サーバーと、監視する knowledge                              | 監視用のマシンで `monitoring/` の構成を動かしている間。メールは、異常を見つけたときと直ったとき                    | 管理者への警告のメールと、knowledge の計測を読む要求。利用者、ノート、検索語は含まない                   | 監視の構成を起動するまで送らない                                                                     |
| 設定した計測の収集先                                                                      | 監視を有効にしている間                                                                                             | 処理の回数と時間、サーバーの名前や状態。利用者、ノート、検索語は含まない                                 | `OTEL_EXPORTER_OTLP_ENDPOINT` を設定するまで送らない                                                 |
| 設定した S3 互換ストレージ                                                                | 添付ファイルなどを保存、読み出し、削除するとき                                                                     | 添付ファイル、プロフィールの画像、リンクのカードの画像                                                   | 配布する `compose.yaml` では同じサーバーの VersityGW に保存し、外部には送らない                      |
| ノートやコメントに書かれた URL のサイト、そのリダイレクト先、ページが指定する画像のサイト | URL だけの行があるノートを公開・確定したときと、コメントを投稿・編集したとき。一時的に読めなければ、あとで読み直す | URL と、knowledge が読んでいること。サーバーの IP アドレスも伝わる                                       | 初期設定で読む。管理画面の「全体設定」で「外部サイトへのリンク」を「URL のまま表示」にすると読まない |

`OUTBOUND_ALLOWED_HOSTS` を設定すると、Webhook、管理画面で設定した推論サーバー、リンク先のサイトを、指定したホストに限れます。特定のリンク先のサイトだけを読ませないときは、管理画面の「全体設定」の「カードにしないサイト」に入力します。

**閲覧者のブラウザーから送るもの**

| 相手                                                                                      | 通信するとき                         | 止め方                                     |
| ----------------------------------------------------------------------------------------- | ------------------------------------ | ------------------------------------------ |
| 設定した ID プロバイダー                                                                  | SSO でログインや本人確認をするとき   | SSO を設定しない                           |
| 添付した HTML が部品を読み込む CDN と、HTML のスクリプトが指定した相手                    | その HTML を表示したとき             | `HTML_ATTACHMENT_SCRIPTS=false` を設定する |
| 本文の動画の YouTube と SharePoint（サインインの確認で Microsoft のログインのサイトにも） | 閲覧者が動画の再生ボタンを押したとき | 押さなければ通信しない                     |

**利用者の PC から送るもの**

「AI レビュー」を使うために、ブラウザーの拡張機能と連携プログラムを自分の PC に入れた利用者だけが対象です。サーバーは AI のサービスと通信しません。

| 相手                                                                                       | 通信するとき                                 | 送る内容                                   | 止め方                                     |
| ------------------------------------------------------------------------------------------ | -------------------------------------------- | ------------------------------------------ | ------------------------------------------ |
| 利用者が依頼先に選んだ Claude Code、Codex CLI、GitHub Copilot CLI が接続する AI のサービス | 利用者が自分で、下書きのレビューを頼んだとき | 下書きの全文か選んだ範囲と、レビューの指示 | 拡張機能と連携プログラムを PC から削除する |

連携プログラムは、原稿の取得と結果の送信のために、knowledge に直接つなぎます。環境変数のプロキシーの設定（`HTTPS_PROXY` など）は、CLI が AI のサービスにつなぐときだけ使います。

AI には、その PC のファイルの読み書きやコマンドの実行をさせません。原稿に書かれた指示に AI が従っても、できるのは修正の案を返すことだけで、下書きは利用者が案を採用するまで変わりません。

HTML と動画で相手に伝わる内容と、残るリスクは[受け入れているリスク](#受け入れているリスク)に記載しています。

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

## Outbound Communication

knowledge does not send user information or usage data to its developers. It communicates externally only in the following cases.

**Sent from the server**

| Destination                                                                                                           | When                                                                                                                                                                                   | What is sent                                                                                                                                           | Default and how to stop it                                                                                               |
| --------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| The SMTP server you configured                                                                                        | When sending login codes and notification emails                                                                                                                                       | Recipient address, and the subject and body of the email. Notifications include note titles and excerpts from notes and comments                       | Nothing is sent until you configure an SMTP server                                                                       |
| The ID provider you configured                                                                                        | When logging in or confirming identity with SSO, and when an admin tests the connection                                                                                                | Values needed to confirm the person's identity                                                                                                         | Nothing is sent until you configure SSO                                                                                  |
| The webhook destinations you configured                                                                               | When a note changes, and right after a webhook is registered                                                                                                                           | The fact that something changed, when, and a sequence number for changes, which also increases when private notes change. Note content is not included | Nothing is sent until you register a webhook                                                                             |
| The inference server you configured                                                                                   | When building the semantic search index, when searching, and when an admin tests the connection                                                                                        | Titles, file names, and text of notes and attachments, and search terms                                                                                | Nothing is sent until you configure an inference server                                                                  |
| The SMTP server configured on the monitoring machine, and the knowledge server it monitors                            | While the `monitoring/` configuration is running on a monitoring machine. Emails are sent when a problem is found and when it is resolved                                              | Alert emails to admins, and requests that read metrics from knowledge. Users, notes, and search terms are not included                                 | Nothing is sent until you start the monitoring configuration                                                             |
| The metrics collector you configured                                                                                  | While monitoring is enabled                                                                                                                                                            | Counts and durations of operations, and the name and state of the server. Users, notes, and search terms are not included                              | Nothing is sent until you set `OTEL_EXPORTER_OTLP_ENDPOINT`                                                              |
| The S3-compatible storage you configured                                                                              | When saving, reading, or deleting attachments and other files                                                                                                                          | Attachments, profile images, and images for link cards                                                                                                 | The distributed `compose.yaml` stores files in VersityGW on the same server and sends nothing externally                 |
| Sites at URLs written in notes and comments, their redirect destinations, and the sites of images those pages specify | When a note with a line that contains only a URL is published or saved as private, or such a comment is posted or edited. If a page is temporarily unavailable, it is read again later | The URL and the fact that knowledge is reading it. The server's IP address is also revealed                                                            | Read by default. To stop it, open "Global settings" in the admin screen and set "Links to other sites" to "Show as URLs" |

Set `OUTBOUND_ALLOWED_HOSTS` to limit webhooks, the inference server set in the admin screen, and linked sites to the hosts you specify. To stop the server from reading only certain linked sites, enter them in "Sites not shown as cards" in "Global settings" in the admin screen.

**Sent from the reader's browser**

| Destination                                                                                      | When                                              | How to stop it                               |
| ------------------------------------------------------------------------------------------------ | ------------------------------------------------- | -------------------------------------------- |
| The ID provider you configured                                                                   | When logging in or confirming identity with SSO   | Do not configure SSO                         |
| CDNs from which attached HTML loads its parts, and destinations specified by scripts in the HTML | When that HTML is displayed                       | Set `HTML_ATTACHMENT_SCRIPTS=false`          |
| YouTube and SharePoint for videos in notes (and the Microsoft login site, to check sign-in)      | When the reader clicks the play button of a video | Nothing is sent unless the button is clicked |

**Sent from a user's PC**

This applies only to users who installed the browser extension and the companion program on their own PC to use AI review. The server does not communicate with any AI service.

| Destination                                                                                             | When                                               | What is sent                                                      | How to stop it                                             |
| ------------------------------------------------------------------------------------------------------- | -------------------------------------------------- | ----------------------------------------------------------------- | ---------------------------------------------------------- |
| The AI service that Claude Code, Codex CLI, or GitHub Copilot CLI connects to, whichever the user chose | When the user requests a review of their own draft | The whole draft or the selected part, and the review instructions | Remove the extension and the companion program from the PC |

The AI cannot read or write files on that PC or run commands. Even if the AI follows instructions written in a draft, all it can do is return suggestions, and the draft does not change until the user applies them.

For what HTML and videos reveal to these sites and the remaining risks, see [Accepted Risks](#accepted-risks).

## Accepted Risks

- Scripts in attached HTML run within a frame isolated from the screen. Although they cannot access the viewer's session or other notes, they can send the HTML content and the viewer's IP address externally via WebRTC, link prefetching, new tabs opened by viewer operations, or navigation within the frame to sites in `EXTERNAL_VIDEO_ORIGINS`. Only logged-in users can post HTML, and a record of the poster remains.
- Attached HTML can load scripts, styles, and fonts from CDNs specified in `CDN_ORIGINS` of `apps/api/src/html-frame.ts`. If a CDN is tampered with, the HTML content and the viewer's IP address might be sent externally in the same way. Even without tampering, the viewer's IP address will be transmitted to the CDN operator. Which page was viewed will not be transmitted.
- To avoid these two risks, operators can set `HTML_ATTACHMENT_SCRIPTS=false` to disable script execution and external loading in attached HTML. By default, scripts are executed.
- YouTube and SharePoint videos in notes load the site's player into a frame only when the viewer clicks the button. The site operator learns the viewer's IP address and the knowledge origin, but not which note was viewed. Sites that can be loaded into the frame are limited to `EXTERNAL_VIDEO_ORIGINS` in `packages/contract/src/index.ts`.
- Metadata such as location information is removed when saving videos. However, information embedded in video data by recording devices in proprietary formats may remain unidentified. If you do not want the recording location to be known, please re-export the video before attaching it.
- Email addresses that do not belong to allowed domains can still request login codes if registered in `ADMIN_EMAILS`. Therefore, the presence or absence of address registration can be known from the difference in responses. To log in, a code sent to that address is required.
- `GET /changes` returns the IDs and updated dates/times of notes that currently do not have viewing permission, so that copies of notes that are no longer viewable can be deleted. The scope includes notes whose visibility, viewers, or co-editors have changed, and notes moved to or restored from the trash. Notes that did not have viewing permission from the beginning are also included. Titles and body text are not returned.
- Each login method has its own limitations. For details, refer to [Login Restrictions and Risks](./deploy/README.en.md#login-restrictions-and-risks) in the operations guide.
