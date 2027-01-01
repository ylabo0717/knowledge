# Search notes, create drafts, and get them reviewed with Claude Code

Add the knowledge plugin to Claude Code, and you can ask it in your terminal to search notes, turn your work into a draft, or review a draft you wrote.

The plugin contains the connection that lets the AI use knowledge (MCP) and three Skills. A Skill is a set of instructions that the AI follows.

| Skill               | What it does                                                                          |
| ------------------- | ------------------------------------------------------------------------------------- |
| `/knowledge:search` | Searches and reads notes, then answers and tells you which note the answer came from. |
| `/knowledge:write`  | Turns your work, or a Markdown or HTML file on your computer, into a draft note.      |
| `/knowledge:review` | Reads your draft and suggests edits one at a time. It doesn't change the draft.       |

## What you need

- A computer with Claude Code
- An API token for knowledge ([how to create a token](/help/connect-ai)). To create drafts, use a token with the permission **Drafts only (can also create and update drafts, but not publish)**.

## Install the plugin

The page where you created the token shows the command that installs the plugin. Copy it and run it in a terminal.

![A terminal after installing the plugin, with numbers on the command and the line that says it was installed](/manual/en/claude-code-install.png)

1. This is the command you copied. The part after `url=` is the address of your knowledge site.
2. When you see `Installed plugin`, the plugin is installed.

The last message, `1 userConfig option not yet set`, appears because you haven't entered the token yet. You do that next.

## Enter the token

Run `claude` in the terminal to open Claude Code, and then run this command.

```text
/plugin configure knowledge@ylabo0717-knowledge
```

![The plugin settings, with a number on the API token field](/manual/en/claude-code-configure.png)

1. The first field, the MCP URL, is selected when the settings open. Press `↓` to move to the second field, “API トークン” (API token), and paste your token. Everything except the last 6 characters is hidden with `*`. The field names are shown in Japanese.

Press `Enter` to save, and then restart Claude Code.

## Check the connection

Run `/mcp` in Claude Code.

![The list of connections, with a number on the line for knowledge](/manual/en/claude-code-connected.png)

1. If `plugin:knowledge:knowledge` has a `✔`, you're connected.

Press `Esc` to close the list.

## Ask it to search notes

Ask what you want to know in your own words. When you ask about a procedure or why something was decided, the AI chooses `/knowledge:search` by itself. If it doesn't, type `/knowledge:search` followed by your question.

![Asking for a search, with numbers on the question and the address of the note the answer came from](/manual/en/claude-code-search.png)

1. This is the question.
2. This is the address of the note the answer came from. Open it to check what it says.

If you're asked whether to allow a tool, check what it does and allow it.

The AI can search only the notes that you can read. The wording of the answer differs each time, even for the same question.

## Ask it to create a draft

When you finish some work, type `/knowledge:write` followed by what you want written up. The AI creates a draft based on what you discussed in the same conversation.

![Asking for a draft, with numbers on the request and the address of the new draft](/manual/en/claude-code-write.png)

1. This is the request. You can also ask something like “Write up the steps of this work as a draft note”.
2. This is the address of the new draft.

You can also use a file on your computer. For example, ask “Make report.md a draft note”.

## Check and publish

Open the address of the draft and check what it says.

![The editor showing the draft the AI created, with numbers on the title, the AI generated switch, and the button to open publish settings](/manual/en/claude-code-draft.png)

1. Read the title and the body, and fix any mistakes. Make sure there are no passwords or anything else that other people shouldn't see.
2. If AI wrote at least half of the body, turn on **AI generated (self-reported)**.
3. Select **Publish settings** and choose who can read the note. The rest is the same as in [Write and publish a note](/help/publish).

## Have your draft reviewed

Before you publish a draft you wrote, you can have the AI read it. If you only want reviews, a token with the permission **Suggestions only (can also read drafts and suggest edits, but not change them)** is enough.

Type `/knowledge:review` followed by the address of the editor and what you want checked. For example, ask “Look for typos and anything a first-time reader wouldn't understand”. If you don't say what to check, the AI looks for typos and hard-to-read sentences.

Select **Suggested edits** in the editor to see each edit, and apply or decline it. The rest is the same as in [Get suggested edits for a draft](/help/connect-ai).

## Keep the plugin up to date

To get new versions of the plugin automatically, run `/plugin` in Claude Code, open `ylabo0717-knowledge` under `Marketplaces`, and select `Turn on auto-update`.

## If something goes wrong

- If `/mcp` shows a `✘`, run `/plugin configure knowledge@ylabo0717-knowledge` again, check that the MCP URL ends with `/mcp`, and enter the token again. Also check whether the token has expired.
- If your old token is still used, a connection you added before the plugin may still be there. Run `claude mcp remove --scope user knowledge` in a terminal, and then restart Claude Code.
- If the AI can search but can't create drafts, check whether the token is read-only.
- If the results of a review don't appear in the editor, create a new token. Read-only tokens and tokens created before **Suggestions only** became available can't suggest edits, so the results appear in the Claude Code conversation instead.
- If `/knowledge:search` doesn't appear in the suggestions, restart Claude Code.
