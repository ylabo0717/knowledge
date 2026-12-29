# knowledge プラグイン

このプラグインをインストールすると、Claude Code から [knowledge](https://github.com/ylabo0717/knowledge) に MCP で接続し、次の 2 つのスキルを使えます。

プラグインに含まれるのは `/mcp` への接続設定と、ノートの検索や作成の手順です。knowledge のサーバーにプラグイン専用の機能はなく、ほかの MCP クライアントからも同じ `/mcp` に接続できます。

| スキル              | 機能                                                                                                       |
| ------------------- | ---------------------------------------------------------------------------------------------------------- |
| `/knowledge:search` | ノートを検索し、出典を示して回答します。手順や過去の経緯を質問すると、スキル名を指定しなくても使われます。 |
| `/knowledge:write`  | 作業結果や手元の Markdown・HTML をノートの下書きにまとめます。公開するのは明示的に依頼したときだけです。   |

## インストールと接続設定

knowledge の「AI とつなぐ（MCP）」で API トークンを発行します。

すでに `claude mcp add` で同じ URL を登録している場合は、その設定がプラグインより優先され、以前のトークンが使われます。インストール前に `claude mcp remove --scope user knowledge` で以前の登録を解除してください。

次のコマンドの `https://knowledge.example.com/mcp` を利用中の knowledge の MCP 接続先 URL に置き換え、ターミナルで実行します。

```bash
claude plugin install knowledge --marketplace ylabo0717/knowledge \
  --config url=https://knowledge.example.com/mcp
```

続いて Claude Code で次のコマンドを実行します。

```
/plugin configure knowledge@ylabo0717-knowledge
```

先ほど発行した API トークンを入力し、Claude Code を再起動します。Claude Code はほかの認証情報と同じ場所にトークンを保存します。

- トークンの有効期限が近づいたら、新しいトークンを発行します。上記の `/plugin configure` で新しいトークンを設定し、Claude Code を再起動してから以前のトークンを失効させてください。
- プラグインを自動で更新するには、`/plugin` の「Marketplaces」で `ylabo0717-knowledge` の自動更新をオンにします。

HTML を 1 つのファイルにまとめるスクリプトを使うには Node.js 20 以上が必要です。ほかの機能は Node.js がなくても使えます。
