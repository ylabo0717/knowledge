<img src="./apps/web/app/icon.svg" alt="" width="96" height="96">

# knowledge

日本語 | [English](./README.en.md)

knowledge は自分のサーバーで動かせる Markdown ノートです。メモをそのまま人や AI エージェントと共有できます。

![公開したノートを読む画面](./docs/images/read.ja.png)

## 特徴

- **下書き**　自動で保存され、本人と共同編集者だけが読めます。公開範囲は「公開」「指定した人だけ」「非公開」から選べます。
- **Markdown**　原稿とプレビューを並べて書けます。数式、Mermaid の図、表、コードの色付けに対応しています。
- **日本語検索**　本文と Word・PowerPoint・PDF の中身を検索できます。埋め込みモデルを別途起動すると、意味の近い表現でも探せます。
- **AI 連携**　Claude Code や Claude Desktop などの MCP クライアントから本人の権限で検索・読み書きができます。AI が書いたものは区別して表示します。
- **ノートへの反応**　書いた人は読者数、閲覧回数、いいね、コメント、ほかのノートからのリンクを確認できます。
- **変更履歴**　変更点を確認して、いつでも以前のバージョンに戻せます。
- **情報を集めない**　利用状況を開発側へ送る仕組みはありません。匿名の統計も送りません。今後も入れないことを[入れるもの・入れないもの](./SCOPE.md)で約束しています。

![ノートを書く画面。左が原稿、右がプレビュー](./docs/images/write.ja.png)

画面とメールは日本語と英語に対応しています。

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

## AI とつなぐ

「AI とつなぐ（MCP）」で API トークンを発行し、接続設定をコピーします。Claude Code では[検索・作成・レビュー用プラグイン](./plugins/knowledge/README.md)も使えます。

REST API も同じトークンで使えます。仕様は `/api/v1/openapi.json` をご覧ください。

## 参考にしたサービス

以下のサービスの開発者のみなさんに感謝します。

- [Knowledge](https://github.com/support-project/knowledge) が開発のきっかけです。Markdown で書いて共有する仕組みなどを参考にし、コードは一から書きました。
- [Zenn](https://zenn.dev/) の本文のレイアウト、メッセージや折りたたみの記法、絵文字付きの記事一覧、本の機能
- [nani.now](https://nani.now/) のボタンや入力欄の設計、操作にすぐ反応する工夫
- [Obsidian](https://obsidian.md/) の `[[ノート名]]` とバックリンク、ライブプレビュー、個人用のノート
- [Qiita](https://qiita.com/) の新着順、タグのフォロー、検索の絞り込み、ブックマーク内の検索
- [GitHub](https://github.com/) の活動カレンダー、検索条件の保存、新着の既読管理
- [nowen-note](https://github.com/cropflre/nowen-note) の書式を保った貼り付け、検索と置換、選択範囲へのコメント、画像編集（コードの流用はありません）

## ライセンス

[Apache License 2.0](./LICENSE) で公開しています。現状のまま、無保証で提供します。使って生じた損害について、作者は責任を負いません。正式な条件は LICENSE の第 7 条と第 8 条です。

同梱ソフトウェアのライセンスとソースコードの入手先は [docs/third-party.md](./docs/third-party.md) を、脆弱性の報告方法は [SECURITY.md](./SECURITY.md) を参照してください。
