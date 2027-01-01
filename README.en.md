<img src="./apps/web/app/icon.svg" alt="" width="96" height="96">

# knowledge

[日本語](./README.md) | English

knowledge is a self-hosted Markdown notebook. Write everyday notes and share them with people and AI agents.

![Screen for reading published notes](./docs/images/read.en.png)

## Features

- **Drafts.** Only you and your co-editors can read your autosaved drafts. When you publish, choose Public, Specific people, or Private.
- **Markdown.** Write alongside a live preview with support for math, Mermaid diagrams, tables, and syntax highlighting.
- **Japanese search.** Search notes and text in Word, PowerPoint, and PDF files. Run an embedding model to find related notes even when the wording differs.
- **AI agents.** MCP clients such as Claude Code and Claude Desktop can search, read, and write notes with your permissions. AI contributions are labeled.
- **Feedback.** See reader and view counts, likes, comments, and links from other notes.
- **Version history.** Compare changes and restore an earlier version at any time.
- **No data collection.** There is no mechanism to send usage data to the developers, not even anonymous statistics. We promise in [What we include and what we don't](./SCOPE.en.md) that we will never add one.

![Note writing screen. Draft on the left, preview on the right](./docs/images/write.en.png)

The interface and emails are available in Japanese and English.

## Try It Out

Docker (Compose v2) is required.

```bash
git clone https://github.com/ylabo0717/knowledge.git
cd knowledge
docker compose up --build
```

For the local HTTP demo, use a Chromium-based browser or Firefox. WebKit on macOS needs HTTPS to sign in.

1. Open http://localhost:3000 and enter the administrator's email address, `alice@example.com`.
2. Open the email at http://localhost:8025 and enter the login code on the sign-in screen. Email stays local.

To clean up and delete data when finished, run `docker compose down -v`.

## Production Deployment

Run knowledge on a single Linux server with Docker Compose. You'll need a hostname, a TLS certificate for that hostname, and an SMTP server. See the [deployment and operations guide](./deploy/README.en.md).

Users can sign in with an emailed code or OpenID Connect SSO. SSO with Entra ID has yet to be tested in a live environment.

## Connecting with AI

Open **Connect AI (MCP)**, create an API token, and copy the connection settings. The [Claude Code plugin](./plugins/knowledge/README.en.md) includes skills for searching notes, creating drafts, and reviewing drafts.

Use the same token for the REST API. The OpenAPI specification is at `/api/v1/openapi.json`.

## Inspired By

Thanks to the creators of these projects for inspiring knowledge.

- [Knowledge](https://github.com/support-project/knowledge) inspired this project, especially the idea of sharing notes written in Markdown. We wrote the code from scratch.
- [Zenn](https://zenn.dev/) inspired the reading layout, Markdown callouts and collapsible sections, emoji in article lists, and books.
- [nani.now](https://nani.now/) inspired the buttons, input fields, and immediate feedback on interactions.
- [Obsidian](https://obsidian.md/) inspired `[[note links]]`, backlinks, live previews, and personal notebooks.
- [Qiita](https://qiita.com/) inspired the latest posts feed, tag following, search filters, and bookmark search.
- [GitHub](https://github.com/) inspired the activity calendar, saved searches, and read markers.
- [nowen-note](https://github.com/cropflre/nowen-note) inspired pasting with formatting, find and replace, comments on selected text, and image editing. We didn't reuse its code.

## License

Released under the [Apache License 2.0](./LICENSE). Provided as-is, without warranty of any kind. The author takes no responsibility for any damages arising from its use. Formal terms are stated in Sections 7 and 8 of the LICENSE.

See [third-party licenses and source code](./docs/third-party.en.md) or [how to report a vulnerability](./SECURITY.md#if-you-find-a-vulnerability).
