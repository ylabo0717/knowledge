<img src="./apps/web/app/icon.svg" alt="" width="96" height="96">

# knowledge

English | [日本語](./README.ja.md)

A service for writing everyday notes in Markdown and sharing them directly. You can run it on your own server, and the written notes can be read by both humans and AI agents.

![Screen for reading published notes](./docs/images/read.en.png)

## Features

- **Start directly from taking notes.** What you are writing is saved automatically, and until published, it is visible only to you and your co-editors. The visibility can be selected from "Public," "Specific people," or "Private."
- **Write in Markdown.** You can write while checking the final output with the draft and preview side by side. It supports math equations, Mermaid diagrams, tables, and code syntax highlighting.
- **Searchable in Japanese.** In addition to the main text of the notes, text inside Word, PowerPoint, and PDF files can also be searched. By running a separate embedding model, you can search for notes with similar meanings even if the wording differs.
- **Usable from AI agents.** From MCP-compatible tools like Claude Code, you can search, read, and write notes within the scope of your user permissions. Content written by AI is displayed clearly distinguished from content written by humans.
- **Get notified when your notes are read.** The number of readers, likes, comments, and links from other notes are delivered to the author.
- **Change history is preserved.** You can check differences from previous versions and revert to them at any time.

![Note writing screen. Draft on the left, preview on the right](./docs/images/write.en.png)

The UI screen and emails support both Japanese and English.

## Try It Out

Docker (Compose v2) is required.

```bash
git clone https://github.com/ylabo0717/knowledge.git
cd knowledge
docker compose up --build
```

For the local HTTP demo, use a Chromium-based browser or Firefox. WebKit on macOS needs HTTPS to sign in.

1. Once started, open http://localhost:3000 and enter `alice@example.com`. This address will become the administrator.
2. Enter the login code sent to http://localhost:8025. Emails are not sent externally.

To clean up and delete data when finished, run `docker compose down -v`.

## Production Deployment

It runs on a single Linux server using Docker Compose. A hostname, its SSL/TLS certificate, and an SMTP server to send emails are required. For logging in, you can use a code received via email or OpenID Connect SSO.

Instructions can be found in [deploy/README.md](./deploy/README.md) (in Japanese). It also covers backup, monitoring, and troubleshooting methods.

SSO with Entra ID has not yet been verified in a real environment.

## Connecting with AI

When you issue an API token from "Connect AI (MCP)" in the menu, the connection instructions will be displayed in a ready-to-copy format. For Claude Code, there is also a [plugin](./plugins/knowledge/README.md) with skills for searching and writing notes. The same token can also be used for the REST API. The API specification file is located at `/api/v1/openapi.json`.

## Inspired By

This service was built by learning a great deal from the following services. With respect and gratitude to all the creators:

- [Knowledge](https://github.com/support-project/knowledge): An open-source internal knowledge sharing tool that inspired the creation of this service. Many features were referenced, starting with the concept of writing and sharing in Markdown. This repository is a separate software built from scratch and does not use the same code.
- [Zenn](https://zenn.dev/): Greatly influenced both the reading UI and writing style. Referenced the easy-to-read body text layout, Markdown syntax such as message blocks and accordions, article lists marked with emojis, and grouping articles into a book.
- [nani.now](https://nani.now/): Referenced the design of UI components like buttons and input fields, the tactile feedback when clicked, and the design philosophy of responsive operations that don't keep users waiting.
- [Obsidian](https://obsidian.md/): Referenced `[[Note Name]]` links and backlinks, an editor where you can see the final layout as you write, and its usage as a personal notebook.
- [Qiita](https://qiita.com/): Referenced the sorting of recent posts, following tags, search filtering, and searching within bookmarks.
- [GitHub](https://github.com/): Referenced the contribution calendar showing activity records by color intensity, saving search conditions, and tracking how far recent updates have been checked.
- [nowen-note](https://github.com/cropflre/nowen-note): Referenced rich-text formatting retention on paste, searching and replacing text while writing, commenting on selected text, and image editing. No code is shared.

## License

Released under the [Apache License 2.0](./LICENSE). Provided as-is, without warranty of any kind. The author takes no responsibility for any damages arising from its use. Formal terms are stated in Sections 7 and 8 of the LICENSE.

Licenses for bundled third-party software and source code locations are listed in [docs/third-party.md](./docs/third-party.md) (in Japanese), and instructions for reporting vulnerabilities are in [SECURITY.md](./SECURITY.md).
