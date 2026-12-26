# knowledge プラグイン

[knowledge](https://github.com/ylabo0717/knowledge) を Claude Code から使うためのプラグイン。MCP の接続と、次の 2 つの Skill が入る。

knowledge は特定のツールを前提にしないので、サーバーにこのプラグインのための機能はない。配るのは、どの MCP クライアントでも使える `/mcp` の接続の設定と、使い方だけ。

| Skill               | すること                                                                                     |
| ------------------- | -------------------------------------------------------------------------------------------- |
| `/knowledge:search` | ノートを探して、出典つきで答える。手順や過去の経緯を聞くと、名前を呼ばなくても使われる       |
| `/knowledge:write`  | 作業の結果や、手元の Markdown・HTML を、ノートの下書きにまとめる。公開は、頼んだときだけする |

## 入れ方

knowledge の画面の「AI とつなぐ（MCP）」で API トークンを発行し、次のコマンドの URL を置き換えて実行する。

```bash
claude plugin install knowledge --marketplace ylabo0717/knowledge \
  --config url=https://knowledge.example.com/mcp
```

続けて Claude Code の中で次のコマンドを実行し、トークンを入力してから、Claude Code を起動し直す。値は Claude Code の認証情報の保存先に入る。

```
/plugin configure knowledge@ylabo0717-knowledge
```

- トークンの有効期限が近づいたら、新しいトークンを発行し、同じ `/plugin configure` で入れ替えて Claude Code を起動し直してから、前のトークンを失効させる
- 新しい版を自動で受け取るには、`/plugin` の Marketplaces で `ylabo0717-knowledge` の自動更新をオンにする
- 先に `claude mcp add` で同じ URL を登録していると、プラグインの設定より優先され、前のトークンが使われる。`claude mcp remove --scope user knowledge` で外してから入れる

HTML を 1 つのファイルにまとめるスクリプトは、Node.js 20 以上で動く。Node.js がなくても、ほかの機能は使える。
