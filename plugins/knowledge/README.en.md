# knowledge plugin

[日本語](./README.md) | English

Search and create [knowledge](https://github.com/ylabo0717/knowledge) notes, and have your drafts reviewed, from Claude Code. The connection endpoint is `/mcp`, shared with other MCP clients.

| Skill               | What it does                                                                                    |
| ------------------- | ----------------------------------------------------------------------------------------------- |
| `/knowledge:search` | Answers with sources. Automatically searches when asked about procedures or background details. |
| `/knowledge:write`  | Creates drafts from work results, Markdown, or HTML. Publishes only when explicitly requested.  |
| `/knowledge:review` | Reads your draft and suggests edits one at a time. Doesn't change the draft.                    |

## Install and connect

In knowledge, open **Connect AI (MCP)** and create an API token. If you only want draft reviews, **Suggestions only** access is enough.

If you already registered the same URL with `claude mcp add`, run `claude mcp remove --scope user knowledge` first. Otherwise, Claude Code will keep using the old token.

Replace the example URL with your server’s MCP URL and run this command in a terminal.

```bash
claude plugin install knowledge --marketplace ylabo0717/knowledge \
  --config url=https://knowledge.example.com/mcp
```

In Claude Code, open the plugin settings.

```
/plugin configure knowledge@ylabo0717-knowledge
```

Enter the API token and restart Claude Code. The token is saved in the same location as other credentials.

## Updates

- **Token** — Create a replacement before the current token expires. Enter it with the `/plugin configure` command above. Restart Claude Code, then revoke the old token.
- **Plugin** — Open `/plugin` → **Marketplaces** and enable automatic updates for `ylabo0717-knowledge`.

Node.js 20 or higher is required only when bundling HTML into a single file.
