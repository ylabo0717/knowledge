# knowledge プラグイン

日本語 | [English](./README.en.md)

Claude Code から [knowledge](https://github.com/ylabo0717/knowledge) のノートの検索・作成と、下書きのレビューができます。接続先はほかの MCP クライアントと共通の `/mcp` です。

| スキル              | 機能                                                                               |
| ------------------- | ---------------------------------------------------------------------------------- |
| `/knowledge:search` | 出典付きで回答します。手順や経緯を尋ねると自動で検索します。                       |
| `/knowledge:write`  | 作業結果や Markdown・HTML から下書きを作ります。明示的に頼んだときだけ公開します。 |
| `/knowledge:review` | 下書きを読み、修正を 1 件ずつ提案します。下書きは書き換えません。                  |

## インストールと接続設定

knowledge の「AI とつなぐ（MCP）」で API トークンを発行します。下書きのレビューだけに使うなら、権限は「修正提案まで」で足ります。

同じ URL を `claude mcp add` で登録済みなら、先に `claude mcp remove --scope user knowledge` で解除します。残すと以前のトークンが優先されます。

URL を自分の環境に合わせてターミナルで実行します。

```bash
claude plugin install knowledge --marketplace ylabo0717/knowledge \
  --config url=https://knowledge.example.com/mcp
```

Claude Code で設定を開きます。

```
/plugin configure knowledge@ylabo0717-knowledge
```

API トークンを入力して Claude Code を再起動します。トークンはほかの認証情報と同じ場所に保存されます。

## 更新

- **トークン**　期限前に再発行し、上の `/plugin configure` で設定します。再起動後に古いトークンを失効させます。
- **プラグイン**　`/plugin` →「Marketplaces」で `ylabo0717-knowledge` の自動更新をオンにします。

Node.js 20 以上が必要なのは HTML を 1 ファイルにまとめる場合だけです。
