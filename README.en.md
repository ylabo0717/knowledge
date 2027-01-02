<p align="center">
  <picture>
    <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="./docs/images/readme/hero-narrow-dark.svg">
    <source media="(max-width: 600px)" srcset="./docs/images/readme/hero-narrow-light.svg">
    <source media="(prefers-color-scheme: dark)" srcset="./docs/images/readme/hero-wide-dark.svg">
    <img src="./docs/images/readme/hero-wide-light.svg" alt="A note mascot writes a note and shares it with friends and AI, receiving hearts and comments in return" width="100%">
  </picture>
</p>

<h1 align="center">knowledge</h1>

<p align="center"><strong>Host your own knowledge-sharing site where anyone can write with ease.</strong></p>

<p align="center">
  <a href="https://github.com/ylabo0717/knowledge/releases/latest"><img src="https://img.shields.io/github/v/release/ylabo0717/knowledge?label=release&color=0b72d9" alt="Latest release"></a>
  <a href="https://github.com/ylabo0717/knowledge/actions/workflows/ci.yml"><img src="https://github.com/ylabo0717/knowledge/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI"></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-0b72d9" alt="License: Apache 2.0"></a>
</p>

<p align="center">
  <a href="./README.md">日本語</a> | English
</p>

<p align="center">
  <a href="#features">Features</a> ・
  <a href="#-connect-with-ai">AI Integration</a> ・
  <a href="#try-it-out">Try It Out</a> ・
  <a href="#production-deployment">Production Use</a> ・
  <a href="./SCOPE.en.md">Scope (What's in and out)</a>
</p>

knowledge is an open-source platform for hosting your own knowledge-sharing site. Write down workflows, findings, and quick tips in Markdown notes so others can search, read, and leave feedback or questions.

Great for personal notes, as well as sharing among friends, schools, companies, or communities. All notes and usage logs stay safely on your own server.

<p align="center"><img src="./docs/images/readme/home.en.png" alt="Home screen showing recent notes, such as coffee brewing guides, camping checklists, and backup procedures" width="720"></p>

## Features

### <img src="./docs/images/readme/write.svg" alt="" width="64" height="64" align="center"> Write with ease

Just click "Write," enter a title and body, and you're good to go. Changes are saved automatically. Until published, notes are only visible to you and your co-editors.

- Write while previewing the formatted Markdown side-by-side.
- Paste images directly to insert them. Tables, math formulas, Mermaid diagrams, and syntax-highlighted code are also supported.
- Control visibility with "Public," "Specific people," or "Private." Even after publishing, you can compare diffs and revert to previous versions.

<p align="center"><img src="./docs/images/readme/write.en.png" alt="Editor view with raw Markdown on the left and a live preview on the right" width="800"></p>

### <img src="./docs/images/readme/find.svg" alt="" width="64" height="64" align="center"> Find what you need

Search not only note contents, but also text inside attached Word, PowerPoint, and PDF files, with support for Japanese.

- Browse via tags, internal links, or "Books" that organize notes in sequence.
- Run a separate embedding model to find semantically related notes, even with different phrasing.

<p align="center"><img src="./docs/images/readme/search.en.png" alt="Search screen showing matching notes and tags for the query &quot;camping&quot;" width="560"></p>

### <img src="./docs/images/readme/react.svg" alt="" width="64" height="64" align="center"> Get feedback

See how many people have read your note at a glance. Likes and comments are delivered via in-app notifications and email.

Backlinks from other notes let you see exactly where your knowledge is helping others.

<p align="center"><img src="./docs/images/readme/react.en.png" alt="Single note view displaying &quot;Read by 3 people&quot; under the title, with 3 likes and 2 comments in the sidebar" width="720"></p>

### <img src="./docs/images/readme/ai.svg" alt="" width="64" height="64" align="center"> Connect with AI

Use your favorite AI tools—like Claude Code or Claude Desktop—to search notes or generate drafts. For example, you can ask:

> Look up how to brew coffee on knowledge
>
> Summarize what I'm working on into a draft in knowledge

The AI only has access to what your permissions allow. You can also restrict what actions it can perform, such as "Read only" or "Drafts only." Notes or drafts written by AI are clearly labeled.

To get started, generate an API token under "Connect AI (MCP)" in the menu and copy the connection settings. Claude Code users can also use the [search, create, and review plugin](./plugins/knowledge/README.en.md). The REST API works with the same token. See `/api/v1/openapi.json` for API specifications.

### <img src="./docs/images/readme/own.svg" alt="" width="64" height="64" align="center"> Self-hosted and private

Runs smoothly on a single server. Export all your notes at once as standard Markdown files and attachments.

No telemetry is sent to developers—not even anonymous statistics. We promise never to add tracking, as outlined in our [Scope](./SCOPE.en.md).

<details>
<summary><strong>See more features</strong></summary>

| Category     | Features                                                                                                                          |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| Writing      | Taking turns with co-editors, templates, diagramming (draw.io), image crop & blur, table editor, HTML report and slide publishing |
| Reading      | Unread feed, follow tags and users, bookmarks, mute notes, built-in preview for Word, PowerPoint, and PDF                         |
| Engaging     | Comment replies, inline comments on text selections, suggested edits, @mentions                                                   |
| Admin        | SSO (OpenID Connect), user management, announcements, usage analytics, audit logs                                                 |
| Integrations | REST API, MCP, Webhooks                                                                                                           |

</details>

Available in both English and Japanese for UI and email notifications. Step-by-step guides with screenshots are available under "Help" in the app menu.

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

## Inspired By

Thanks to the creators of these projects for inspiring knowledge.

- [Knowledge](https://github.com/support-project/knowledge) inspired this project, especially the idea of sharing notes written in Markdown. We wrote the code from scratch.
- [Zenn](https://zenn.dev/) inspired the reading layout, Markdown callouts and collapsible sections, emoji in article lists, and books.
- [nani.now](https://nani.now/) inspired the buttons, input fields, and immediate feedback on interactions.
- [Obsidian](https://obsidian.md/) inspired `[[note links]]`, backlinks, live previews, and personal notebooks.
- [Qiita](https://qiita.com/) inspired the latest posts feed, tag following, search filters, and bookmark search.
- [GitHub](https://github.com/) inspired the activity calendar, saved searches, and read markers.
- [nowen-note](https://github.com/cropflre/nowen-note) inspired pasting with formatting, find and replace, comments on selected text, and image editing. We didn't reuse its code.

## Tools We Use for Development

knowledge is built alongside AI. This service wouldn't have been possible without the following tools. A huge thank-you to their creators.

- [Claude](https://claude.com/product/claude-code) and [Codex](https://openai.com/codex/) are AI agents that collaborate with us across design, implementation, testing, and code review.
- [pstack](https://github.com/cursor/plugins/tree/main/pstack) is a skill set that guides AI agents on our development workflow and design principles.
- [yomiyasu](https://github.com/nanaism/yomiyasu) is a skill that polishes AI-generated Japanese to make it smooth and easy to read.
- [Nani](https://nani.now/) is the translation service we rely on for translating our README and UI into English.

## License

Released under the [Apache License 2.0](./LICENSE). Provided as-is, without warranty of any kind. The author takes no responsibility for any damages arising from its use. Formal terms are stated in Sections 7 and 8 of the LICENSE.

See [third-party licenses and source code](./docs/third-party.en.md) or [how to report a vulnerability](./SECURITY.md#if-you-find-a-vulnerability).
