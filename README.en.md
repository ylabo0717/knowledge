<p align="center">
  <picture>
    <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="./docs/images/readme/hero-narrow-dark.svg">
    <source media="(max-width: 600px)" srcset="./docs/images/readme/hero-narrow-light.svg">
    <source media="(prefers-color-scheme: dark)" srcset="./docs/images/readme/hero-wide-dark.svg">
    <img src="./docs/images/readme/hero-wide-light.svg" alt="A note character writes a memo and sends it to friends and an AI. Hearts and comments come back" width="100%">
  </picture>
</p>

<h1 align="center">knowledge</h1>

<p align="center"><strong>Run a knowledge-sharing site on your own server, where anyone can write freely</strong></p>

<p align="center">
  <a href="https://github.com/ylabo0717/knowledge/releases/latest"><img src="https://img.shields.io/github/v/release/ylabo0717/knowledge?label=release&color=0b72d9" alt="Latest release"></a>
  <a href="https://github.com/ylabo0717/knowledge/actions/workflows/ci.yml"><img src="https://github.com/ylabo0717/knowledge/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI"></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-0b72d9" alt="License: Apache 2.0"></a>
</p>

<p align="center">
  <a href="./README.md">日本語</a> | English
</p>

<p align="center">
  <a href="#what-you-can-do">What you can do</a> ・
  <a href="#-connect-your-ai">Connect AI</a> ・
  <a href="#try-it-out">Try it out</a> ・
  <a href="#production-deployment">Production</a> ・
  <a href="./SCOPE.en.md">What we include and what we don't</a>
</p>

knowledge is open source software for running your own knowledge-sharing site. Write down a procedure, something you looked up, or a small tip as a Markdown note. Others can search for it, read it, and reply with thoughts and questions.

Use it for your own notes, or to share with friends, a school, a company, or a community. Your notes and usage records stay on the server of whoever runs the site.

<p align="center"><img src="./docs/images/readme/home.en.png" alt="Home screen listing recent notes, such as how to brew coffee, what to pack for camping, and how to automate backups" width="720"></p>

## What You Can Do

### <img src="./docs/images/readme/write.svg" alt="" width="64" height="64" align="center"> Write freely

Select **Write**, then enter a title and some text. Your work is saved automatically. Until you publish, only you and your co-editors can read it.

- Write Markdown with a live preview beside it.
- Paste images straight into a note. Tables, math, Mermaid diagrams, and syntax-highlighted code work too.
- Choose who can read each note: Public, Specific people, or Private. After you publish, you can compare changes and restore an earlier version.

<p align="center"><img src="./docs/images/readme/write.en.png" alt="Note writing screen with the Markdown source on the left and the published look on the right" width="800"></p>

### <img src="./docs/images/readme/find.svg" alt="" width="64" height="64" align="center"> Find what you need

Search covers note text and the contents of attached Word, PowerPoint, and PDF files. It handles Japanese as well as English.

- You can also browse by tag, by links between notes, and by books, which collect notes in order.
- Run an embedding model alongside knowledge to find related notes even when the wording differs.

<p align="center"><img src="./docs/images/readme/search.en.png" alt="Search screen. Typing camping lists the matching notes and tags" width="560"></p>

### <img src="./docs/images/readme/react.svg" alt="" width="64" height="64" align="center"> Hear back

Authors can see how many people read their notes. Likes and comments arrive through the notification bell and by email.

You can also see when another note links to yours, so you can follow where your writing was useful.

<p align="center"><img src="./docs/images/readme/react.en.png" alt="A note opened by its author. The number of readers appears under the title, with 3 likes and 2 comments on the left" width="720"></p>

### <img src="./docs/images/readme/ai.svg" alt="" width="64" height="64" align="center"> Connect your AI

Let an AI you choose, such as Claude Code or Claude Desktop, search your notes and write drafts. For example, ask:

> Look up how to brew coffee in knowledge
>
> Summarize what we just did as a draft in knowledge

The AI can only do what you are allowed to do. You can limit it further, for example to read-only or to drafts. What the AI writes is labeled.

To connect, open **Connect AI (MCP)** from the menu, create an API token, and copy the connection settings. The [Claude Code plugin](./plugins/knowledge/README.en.md) includes skills for searching notes, creating drafts, and reviewing drafts. Use the same token for the REST API. The OpenAPI specification is at `/api/v1/openapi.json`.

### <img src="./docs/images/readme/own.svg" alt="" width="64" height="64" align="center"> Own your data

knowledge runs on a single server. You can export your notes in bulk as Markdown with their attachments.

There is no mechanism to send usage data to the developers, not even anonymous statistics. We promise in [What we include and what we don't](./SCOPE.en.md) that we will never add one.

<details>
<summary><strong>See more features</strong></summary>

| For            | Features                                                                                                                                |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Writing        | Take turns with co-editors, templates, drawing diagrams (draw.io), cropping and blurring images, table editing, HTML reports and slides |
| Reading        | Unread list, following tags and people, bookmarks, muting notes, viewing Word, PowerPoint, and PDF files                                |
| Responding     | Replies, comments on selected text, suggested edits, mentions                                                                           |
| Administration | SSO (OpenID Connect), user management, announcements, usage statistics, audit log                                                       |
| Integration    | REST API, MCP, webhooks                                                                                                                 |

</details>

The interface and emails are available in Japanese and English. For illustrated instructions, open the help pages from the app menu.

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

## License

Released under the [Apache License 2.0](./LICENSE). Provided as-is, without warranty of any kind. The author takes no responsibility for any damages arising from its use. Formal terms are stated in Sections 7 and 8 of the LICENSE.

See [third-party licenses and source code](./docs/third-party.en.md) or [how to report a vulnerability](./SECURITY.md#if-you-find-a-vulnerability).
