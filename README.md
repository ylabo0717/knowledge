<p align="center">
  <picture>
    <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="./docs/images/readme/hero-narrow-dark.svg">
    <source media="(max-width: 600px)" srcset="./docs/images/readme/hero-narrow-light.svg">
    <source media="(prefers-color-scheme: dark)" srcset="./docs/images/readme/hero-wide-dark.svg">
    <img src="./docs/images/readme/hero-wide-light.svg" alt="ノートのキャラクターがメモを書き、仲間と AI に届ける。受け取った仲間からハートとコメントが返ってくる" width="100%">
  </picture>
</p>

<h1 align="center">knowledge</h1>

<p align="center"><strong>だれでも気軽に書ける知識共有サイトを、自分のサーバーで動かせます</strong></p>

<p align="center">
  <a href="https://github.com/ylabo0717/knowledge/releases/latest"><img src="https://img.shields.io/github/v/release/ylabo0717/knowledge?label=release&color=0b72d9" alt="最新のリリース"></a>
  <a href="https://github.com/ylabo0717/knowledge/actions/workflows/ci.yml"><img src="https://github.com/ylabo0717/knowledge/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI"></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-0b72d9" alt="ライセンス: Apache 2.0"></a>
</p>

<p align="center">
  日本語 | <a href="./README.en.md">English</a>
</p>

<p align="center">
  <a href="#できること">できること</a> ・
  <a href="#-ai-とつなぐ">AI とつなぐ</a> ・
  <a href="#試す">試す</a> ・
  <a href="#本番で使う">本番で使う</a> ・
  <a href="./SCOPE.md">入れるもの・入れないもの</a>
</p>

knowledge は知識を共有するサイトを自分で立ち上げるための OSS です。手順、調べたこと、ちょっとしたコツを Markdown のノートに書くと、ほかの人が検索して読み、感想や質問を返せます。

1 人のメモにも、仲間うちや学校、会社、コミュニティでの共有にも使えます。書いたノートと利用の記録は、立ち上げた人のサーバーに残ります。

<p align="center"><img src="./docs/images/readme/home.ja.png" alt="トップの画面。コーヒーのいれ方、キャンプの持ち物、バックアップの手順など、新しいノートが並んでいる" width="720"></p>

## できること

### <img src="./docs/images/readme/write.svg" alt="" width="64" height="64" align="center"> 気軽に書く

「書く」を押して、タイトルと本文を入力するだけで始められます。入力した内容は自動で保存されます。公開するまで読めるのは、自分と共同編集者だけです。

- Markdown の見た目を横に並べて確認しながら書けます。
- 画像は貼り付けるだけで入ります。表、数式、Mermaid の図、色付きのコードも使えます。
- 読める人は「公開」「指定した人だけ」「非公開」から選べます。公開後も変更点を見比べて前のバージョンに戻せます。

<p align="center"><img src="./docs/images/readme/write.ja.png" alt="ノートを書く画面。左に Markdown の原稿、右に公開したときの見た目が並んでいる" width="800"></p>

### <img src="./docs/images/readme/find.svg" alt="" width="64" height="64" align="center"> 見つける

ノートの本文だけでなく、添付した Word・PowerPoint・PDF の中身も日本語で検索できます。

- タグ、ノート同士のリンク、ノートを順番にまとめた「本」からもたどれます。
- 埋め込みモデルを別に起動すると、言葉が違っても意味の近いノートが見つかります。

<p align="center"><img src="./docs/images/readme/search.ja.png" alt="検索の画面。「キャンプ」と入力すると、一致したノートとタグが並ぶ" width="560"></p>

### <img src="./docs/images/readme/react.svg" alt="" width="64" height="64" align="center"> 反応が返る

何人に読まれたかが書いた本人に分かります。いいねとコメントはベルとメールで届きます。

ほかのノートからリンクされたことも分かるので、書いたものが役に立った場所をたどれます。

<p align="center"><img src="./docs/images/readme/react.ja.png" alt="自分のノートを開いた画面。タイトルの下に「3 人に読まれました」、左にいいね 3 件とコメント 2 件が表示されている" width="720"></p>

### <img src="./docs/images/readme/ai.svg" alt="" width="64" height="64" align="center"> AI とつなぐ

Claude Code や Claude Desktop など、自分で選んだ AI からノートを検索したり、下書きを書いてもらったりできます。たとえば、次のように頼みます。

> コーヒーのいれ方を knowledge で調べて
>
> いまの作業を knowledge の下書きにまとめて

AI が使えるのは、つないだ人の権限の範囲だけです。「読み取りのみ」「下書きまで」のように、任せる操作も選べます。AI が書いたものは区別して表示します。

つなぐには、メニューの「AI とつなぐ（MCP）」で API トークンを発行し、接続設定をコピーします。Claude Code では[検索・作成・レビュー用プラグイン](./plugins/knowledge/README.md)も使えます。REST API も同じトークンで使えます。仕様は `/api/v1/openapi.json` をご覧ください。

### <img src="./docs/images/readme/own.svg" alt="" width="64" height="64" align="center"> 自分で持つ

1 台のサーバーで動きます。ノートは Markdown と添付ファイルのまま、まとめて書き出せます。

利用状況を開発側へ送る仕組みはありません。匿名の統計も送りません。今後も入れないことを[入れるもの・入れないもの](./SCOPE.md)で約束しています。

<details>
<summary><strong>ほかの機能も見る</strong></summary>

| 場面     | 機能                                                                                                                   |
| -------- | ---------------------------------------------------------------------------------------------------------------------- |
| 書く     | 共同編集者と交代で書く、ひな形、図を描く（draw.io）、画像の切り抜きとぼかし、表の編集、HTML のレポートやスライドの投稿 |
| 読む     | 未読の一覧、タグと人のフォロー、ブックマーク、読まないノートのミュート、Word・PowerPoint・PDF の表示                   |
| 反応する | コメントへの返信、選んだ文へのコメント、修正提案、メンション                                                           |
| 管理する | SSO（OpenID Connect）、ユーザーの管理、お知らせ、利用状況の統計、監査ログ                                              |
| つなぐ   | REST API、MCP、Webhook                                                                                                 |

</details>

画面とメールは日本語と英語に対応しています。操作の手順はアプリのメニューの「使い方」で写真を見ながら確認できます。

## 試す

Docker（Compose v2）が必要です。

```bash
git clone https://github.com/ylabo0717/knowledge.git
cd knowledge
docker compose up --build
```

`localhost` に HTTP でアクセスする場合は Chromium 系のブラウザーか Firefox を使ってください。macOS の WebKit ではログインに HTTPS が必要です。

1. http://localhost:3000 で管理者のメールアドレス `alice@example.com` を入力します。
2. http://localhost:8025 でメールを開き、ログイン画面にログインコードを入力します。メールは外部に届きません。

試用後にデータも削除する場合は `docker compose down -v` を実行します。

## 本番で使う

Linux サーバー 1 台に Docker Compose で導入します。ホスト名、サーバー証明書、SMTP サーバーを用意し、[デプロイと運用](./deploy/README.md)の手順に従ってください。

ログインにはメールで届くコードか SSO（OpenID Connect）を使えます。Entra ID は実環境で未検証です。

## 参考にしたサービス

以下のサービスの開発者のみなさんに感謝します。

- [Knowledge](https://github.com/support-project/knowledge) が開発のきっかけです。Markdown で書いて共有する仕組みなどを参考にし、コードは一から書きました。
- [Zenn](https://zenn.dev/) の本文のレイアウト、メッセージや折りたたみの記法、絵文字付きの記事一覧、本の機能
- [nani.now](https://nani.now/) のボタンや入力欄の設計、操作にすぐ反応する工夫
- [Obsidian](https://obsidian.md/) の `[[ノート名]]` とバックリンク、ライブプレビュー、個人用のノート
- [Qiita](https://qiita.com/) の新着順、タグのフォロー、検索の絞り込み、ブックマーク内の検索
- [GitHub](https://github.com/) の活動カレンダー、検索条件の保存、新着の既読管理
- [nowen-note](https://github.com/cropflre/nowen-note) の書式を保った貼り付け、検索と置換、選択範囲へのコメント、画像編集（コードの流用はありません）

## 開発に使っているツール

knowledge は AI と一緒に開発しています。次のツールがなければ、このサービスはできていませんでした。作った方々に感謝します。

- [Claude](https://claude.com/product/claude-code) と [Codex](https://openai.com/codex/) は設計・実装・テスト・レビューを一緒に進める AI エージェントです。
- [pstack](https://github.com/cursor/plugins/tree/main/pstack) は開発の進め方や設計の原則を AI エージェントに伝えるスキル集です。
- [yomiyasu](https://github.com/nanaism/yomiyasu) は AI が書いた日本語を読みやすく整えるスキルです。
- [Nani](https://nani.now/) は README や画面の英訳に使っている翻訳サービスです。

## ライセンス

[Apache License 2.0](./LICENSE) で公開しています。現状のまま、無保証で提供します。使って生じた損害について、作者は責任を負いません。正式な条件は LICENSE の第 7 条と第 8 条です。

同梱ソフトウェアのライセンスとソースコードの入手先は [docs/third-party.md](./docs/third-party.md) を、脆弱性の報告方法は [SECURITY.md](./SECURITY.md) を参照してください。
