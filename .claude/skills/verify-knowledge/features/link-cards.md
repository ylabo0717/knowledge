# リンクのカード（外のサイト）

公開したノートかコメントに、外のサイトの URL だけを書いた段落があると、ジョブ処理がそのページを 1 回読み、題・説明・画像を保存する。読む画面は、保存したものでリンクをカードにする。読む人のブラウザーは外のサイトにつながらない。カードは URL ごとに 1 つ（`link_cards`）で、使っているノートを `note_link_cards` に持つ。

## Sub-features

- `link-cards-slot`: 公開した HTML では `<p class="link-card-slot"><a href="…">…</a></p>`。文の中の URL、説明を付けたリンク、リストと引用の中は変わらない。ノートの URL と動画の URL は、それぞれの印が優先する。
- `link-cards-reserve`: 公開して 1〜2 秒で `link_cards` に行ができる。1 つのノートで 30 件まで。このサービス自身の URL・利用者名を含む URL・2,000 字を超える URL は作らない。`#` の先は落ちる。ほかのノートのために読んであっても、使い始めたノートのためにもう一度読み、読めるまで見せない（すぐに見せると、ほかの人の非公開ノートにその URL があると分かる）。
- `link-cards-read`: 読めると `title`・`read_at` が入り、`next_attempt_at` が空になる。画像（PNG・JPEG・GIF・WebP、2 MB・4,000 万画素まで）はストレージの `link-cards/<image_id>`。
- `link-cards-retry`: 時間切れ・つながらない・429・5xx は 10 分・1 時間・6 時間後に読み直す。ほかの失敗と 4 回目の失敗であきらめ、次に公開したときにまた読む（コメントを書いても、前からある URL は読み直さない）。前に読めたものは残る。画像だけを読めなければ題と説明を保存し、同じ間隔で読み直す。保存できなければ `SAVE_FAILED`（ログは ERROR）。1 回の読み取りの中で時間切れになったサイトの残りのページは、読まずに時間切れとする。
- `link-cards-address`: プライベートアドレスや `localhost`、80 と 443 のほかのポートは、転送先と画像も含めてつながず `ADDRESS_NOT_ALLOWED`。`OUTBOUND_ALLOWED_HOSTS` にないホストは `HOST_NOT_ALLOWED`。転送先か画像が、管理者の除いたサイトなら `HOST_EXCLUDED`で、回数に数えず 1 日後に読み直す（画像だけなら、画像なしか前の画像のままのカードになる）。
- `link-cards-show`: 読む画面で、読めたページのリンクが `a.link-card`（題 2 行・説明 1 行・サイトの名前。横長の画像は右端いっぱい、正方形と縦長は小さく）になる。リンク先は書いた URL（`#` の先も）のまま。読めていないものは URL のリンクのまま。`GET /notes/{id}/link-cards` は、ノートを読めなければ 404、トークンでは 403、読めなかったわけは返さない。
- `link-cards-comments`: コメントと返信に書いた URL も、書いた・編集した・削除したときに予約し直し、ノートのカードと同じ口で返す。コメント全体で 100 件まで。書いた直後は URL のリンクで、開き直すとカードになる。本文にもコメントにもなくなった URL は、カードも消える。
- `link-cards-preview`: 編集画面のプレビューは、そのノートの公開した本文かコメントにある URL だけをカードにする。書きかけの URL と、作ったばかりのノートは URL のリンクのまま（公開するまで相手のページを読まない）。コメントを書く欄のプレビューはいつも URL のリンク。
- `link-cards-image`: カードの画像は `GET /link-cards/<画像の ID>`（画面と同じオリジン）。ログインしていなければ 404、`cache-control: private, max-age=31536000, immutable`。
- `link-cards-stop`: `/admin/settings` の「外部サイトへのリンク」を「URL のまま表示」にすると、カードがすべて URL のリンクに戻り、ジョブ処理はページを読みに行かない（予約は残る）。「カードで表示」に戻すと、残っていた予約から読む。
- `link-cards-exclude`: `/admin/settings` の「カードにしないサイト」（`linkCardExcludedHosts`）に入れたサイトは、サブドメインも含めて、読む画面・コメント・プレビューのカードがすぐ URL のリンクに戻る。保存した行は消えないので、外せばすぐカードに戻る。まだ読んでいないページは、ジョブ処理がつながず、`attempts` を変えずに `next_attempt_at` を 1 時間後に回す（ログには出ない）。外すと、公開し直さなくても、その時刻に読む。転送先か画像だけが除いたサイトにあるページは、途中のサイトへつなぐので、見直しは 1 日おき。
- `link-cards-gone`: どのノートも使わなくなると行が消え、画像は 10 分ごとの回収で消える。

## How to get to it (user POV)

- 書く画面で、外のサイトの URL だけの段落を書いて公開する。

## Driving it with verify.sh

Preconditions:

- `$V doctor` がすべて `ok`。`W=$($V token bob notes:write)`。
- 外のサイトの代わりをするサーバー。ジョブ処理は公開されたアドレスの 80 と 443 番にしかつながないので、公開のアドレスの範囲で Docker のネットワークを作り、その中で動かす（外へは出ない）。終わったらコンテナ・ネットワーク・`/etc/hosts` の行を消す。

```bash
docker network create --subnet 93.184.216.0/24 cards-site
docker run -d --name cards-site --network cards-site --ip 93.184.216.34 -u 0 -v "$(readlink -f "$(which node)")":/node:ro \
  --entrypoint /node knowledge-verify-postgres:latest -e '
require("node:http").createServer((req, res) => {
  console.log(req.url, JSON.stringify(req.headers));
  if (req.url.startsWith("/article")) return res.setHeader("content-type", "text/html").end("<title>Article</title>");
  if (req.url === "/inside") return res.writeHead(302, { location: "http://127.0.0.1/" }).end();
  res.writeHead(req.url === "/busy" ? 503 : 404).end();
}).listen(80)'
echo '93.184.216.34 cards.example.com' | sudo tee -a /etc/hosts
```

- **読む。** URL だけの段落を持つノートを作って公開する（[notes.md](./notes.md)）。書くのは `http://cards.example.com/article?key=k1#top`・`/inside`・`/busy`。`$V sql "select url, title, image_id, attempts, next_attempt_at from link_cards"` に 1〜2 秒で行ができ、`/article` に `title` が入る。`/busy` は `next_attempt_at` が 10 分後、`/inside` は空。`docker logs cards-site` の要求に Cookie・`referer`・ノートの ID はない。
- **つながない。** `http://localhost/` と `http://169.254.169.254/` を書いて公開する。`grep 'リンク先のページ' .verify/run/worker.log` に `ADDRESS_NOT_ALLOWED` が出て、`title` は空のまま。
- **見せる。** alice でノートを開く（`$V login alice`）。`/article` がカードになり、`/inside` と `/busy` は URL のまま。画像のあるページ（`og:image`）も用意すると、画像の要求先は `http://localhost:13000/link-cards/…` で、`cards.example.com` への要求はない。
- **コメントとプレビュー。** 同じノートに URL だけのコメントと、別の URL の返信を書く。数秒後に開き直すと、どちらもカードになる（`/link-cards` の要求はブラウザーから出ない）。コメントを消すと `note_link_cards` からその URL が消える。編集画面のプレビューでは、公開済みの URL はカード、足したばかりの URL はリンクになる。
- **止める。** 全体設定を「URL のまま表示」にして別の URL のノートを公開する。`docker logs cards-site` の要求は増えず、`attempts` は 0 のまま。「カードで表示」に戻すと数秒で読む。
- **除く。** 「カードにしないサイト」に `https://cards.example.com/article` を貼って保存すると、欄の値は書いたままで、`GET /admin/settings` は `cards.example.com`。ノートを開き直すとカードが URL に戻る。除いたまま `/article?key=k2` のノートを公開しても、`docker logs cards-site` の要求は増えず、`next_attempt_at` が 1 時間後になる。外して保存し、開き直すと元のカードが出る。`$V sql "update link_cards set next_attempt_at = now() where title is null"` で待たずに、`k2` も読む。
- **なくす。** URL を消して公開し直すと、`link_cards` の行が消える。
- **ログ。** 出るのはオリジンだけで、パスとクエリーは出ない。

## Gotchas

- HTTP プロキシは通らない。プロキシしか使えない環境では、本物のサイトはどれも `CONNECTION_FAILED` になる。
- ポートを指定した URL は読まないので、`127.0.0.1` の別のポートで立てたサーバーでは確かめられない。
