<img src="./apps/web/app/icon.svg" alt="" width="96" height="96">

# knowledge

[English](./README.md) | 日本語

普段のメモを Markdown で書き、そのまま共有するためのサービスです。自分のサーバーで動かし、書いたノートは人も AI エージェントも読めます。

![公開したノートを読む画面](./docs/images/read.ja.png)

## 特徴

- **メモから始められます。** 書いている内容は自動で保存され、公開するまでは本人と共同編集者にしか見えません。公開範囲は「公開」「指定した人だけ」「非公開」から選べます。
- **Markdown で書けます。** 原稿とプレビューを並べて、仕上がりを確認しながら書けます。数式、Mermaid の図、表、コードの色付けにも対応しています。
- **日本語で検索できます。** ノートの本文に加えて、Word、PowerPoint、PDF の中の文字も検索できます。別に埋め込みモデルを動かすと、言葉が違っても意味の近いノートを検索できます。
- **AI エージェントから使えます。** MCP に対応した Claude Code などから、本人の権限の範囲でノートを検索し、読み書きできます。AI が書いたものは、人が書いたものと区別して表示します。
- **読まれたことが、書いた人に伝わります。** 読まれた人数、いいね、コメント、ほかのノートからのリンクが本人に届きます。
- **変更履歴が残ります。** 以前のバージョンとの違いを確認して、いつでも戻せます。

![ノートを書く画面。左が原稿、右がプレビュー](./docs/images/write.ja.png)

画面とメールは日本語と英語に対応しています。

## 試す

Docker（Compose v2）が必要です。

```bash
git clone https://github.com/ylabo0717/knowledge.git
cd knowledge
docker compose up --build
```

HTTP の localhost で試すときは Chromium 系のブラウザーか Firefox を使ってください。macOS の WebKit ではログインに HTTPS が必要です。

1. 起動したら http://localhost:3000 を開き、`alice@example.com` と入力します。このアドレスは管理者になります。
2. http://localhost:8025 に届くログインコードを入力します。メールは外には送られません。

データを消して終わるときは `docker compose down -v` を実行します。

## 本番で使う

Linux サーバー 1 台で、Docker Compose を使って動かします。ホスト名とその証明書、メールを送る SMTP サーバーが必要です。ログインにはメールで届くコードか OpenID Connect の SSO を使えます。

手順は [deploy/README.md](./deploy/README.md) にあります。バックアップ、監視、障害の調べ方も載せています。

Entra ID での SSO は実際の環境ではまだ確認していません。

## AI とつなぐ

メニューの「AI とつなぐ（MCP）」で API トークンを発行すると、つなぎ方がそのままコピーできる形で表示されます。Claude Code では、ノートを探す手順と書く手順をまとめた[プラグイン](./plugins/knowledge/README.md)も使えます。同じトークンで REST API も使えます。API の仕様書は `/api/v1/openapi.json` です。

## インスパイアを受けたサービス

このサービスは次のサービスから多くを学んで作っています。作り手のみなさんに敬意と感謝を込めて。

- [Knowledge](https://github.com/support-project/knowledge): このサービスを作るきっかけになった社内ナレッジ共有の OSS です。Markdown で書いて共有する考え方をはじめ、多くの機能を参考にしました。このリポジトリは一から作った別のソフトウェアで、同じコードは使っていません。
- [Zenn](https://zenn.dev/): 読む画面と書き方の両方で、大きな影響を受けました。読みやすい本文の組み方、メッセージや折りたたみなどの Markdown の記法、絵文字を目印にした記事の一覧、記事を 1 冊にまとめる本を参考にしました。
- [nani.now](https://nani.now/): ボタンや入力欄などの部品の作り、押したときの手触り、待たせない操作の考え方を参考にしました。
- [Obsidian](https://obsidian.md/): `[[ノート名]]` のリンクとバックリンク、書きながら仕上がりが見えるエディター、個人のノートとしての使い方を参考にしました。
- [Qiita](https://qiita.com/): 新着の並べ方、タグのフォロー、検索の絞り込み、ブックマークの中の検索を参考にしました。
- [GitHub](https://github.com/): 活動の記録を色の濃さで見せるカレンダー、検索条件の保存、新着をどこまで確認したかの記録を参考にしました。
- [nowen-note](https://github.com/cropflre/nowen-note): 書式を保った貼り付け、書いている文章の検索と置換、選んだ文へのコメント、画像の編集を参考にしました。コードは使っていません。

## ライセンス

[Apache License 2.0](./LICENSE) で公開しています。現状のまま、無保証で提供します。使って生じた損害について、作者は責任を負いません。正式な条件は LICENSE の第 7 条と第 8 条です。

同梱しているソフトウェアのライセンスとソースの入手先は [docs/third-party.md](./docs/third-party.md) に、脆弱性の知らせ方は [SECURITY.md](./SECURITY.md) にあります。
