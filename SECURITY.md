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

## 知ったうえで受け入れていること

- 投稿された HTML は、画面から切り離した枠の中でスクリプトごと動く。読む人のセッションとほかのノートには届かないが、WebRTC や、読む人の操作で開く新しいタブを使えば、その HTML の中身と、読んだ人の接続元を外へ送れる。投稿できるのはログインした人だけで、だれが投稿したかが残る
- 投稿された HTML は、決めた CDN（`apps/api/src/html-frame.ts` の `CDN_ORIGINS`）のスクリプト・スタイル・フォントを読み込める。CDN が改ざんされると、上と同じやり方で、その HTML の中身と読んだ人の接続元を外へ送れる。改ざんされていなくても、CDN の運営者には読んだ人の接続元が伝わる（どのページかは伝えない）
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

## Accepted risks

- Posted HTML runs with its scripts in a sandboxed frame. It cannot reach the reader's session or other notes, but it can send its own content and the reader's IP address to an outside server through WebRTC or a new tab opened by the reader's click. Only signed-in users can post, and the author is recorded.
- Posted HTML can load scripts, styles and fonts from a fixed list of CDNs (`CDN_ORIGINS` in `apps/api/src/html-frame.ts`). A compromised CDN could send out the HTML's content and the reader's IP address in the same way. Even without a compromise, the CDN operator sees the reader's IP address, but not which page was open.
- Location and other metadata are removed from videos when they are saved, but data that some devices mix into the media stream in their own format may remain. Re-export a video before attaching it if the location must stay private.
- Addresses in `ADMIN_EMAILS` can request a sign-in code even outside the allowed domains, so the response reveals whether an address is listed. Signing in still needs the code sent to that address.
- `GET /changes` returns the IDs and change times of notes the caller cannot read, when their visibility, readers or co-editors changed or they were moved to or from the trash, so that copies can be deleted. This can include notes the caller could never read. It does not return titles or bodies.
- The limits of each sign-in method are listed under 「ログインの限り」 in [deploy/README.md](./deploy/README.md) (Japanese).
