# Connect an AI agent to your notes

Connect an AI agent such as Claude Code, and it can search notes to answer you or turn your work into a draft.

This page explains how to create a token, set up the AI, and replace or revoke a token. For Claude Code, there's a plugin that also includes Skills, which are instructions for searching notes and creating drafts. To see how to install it and what to ask, with screenshots, read [Search notes and create drafts with Claude Code](/help/claude-code).

## Create a token

Select **Connect AI (MCP)** in the menu. A token is a key that lets the AI read and write notes on your behalf.

![The page for connecting AI, with numbers on the name, the permission, the expiration, and the button to create a token](/manual/en/connect-ai-issue.png)

1. Enter a name that tells you where the token is used.
2. Choose a permission.
   - If the AI only needs to look things up, choose **Read only (search and view notes)**.
   - If it should also write notes, choose **Drafts only (can also create and update drafts, but not publish)**. You publish and change who can see a note yourself.
   - Choose **Read and write (can also publish, change visibility, and delete)** only if you want the AI to publish for you. It can also post comments and create books.
3. Choose an expiration.
   - For an AI on your own computer, keep 90 days.
   - If you're only trying it out, choose 30 days.
   - For a script that must not stop, choose 365 days and decide when you'll replace the token.
   - Avoid **No expiration** if you can. A leaked token keeps working until someone notices.
4. Select **Create**.

Create a separate token for each place you use one. If one leaks or is no longer needed, you can stop just that one.

## Set up the AI

After you create the token, the token and the commands you need are shown.

![The page after creating a token, with numbers on the two commands for Claude Code and the configuration for other AI agents](/manual/en/connect-ai-setup.png)

1. For Claude Code, copy this command and run it in a terminal.
2. Then run this command in Claude Code, enter your token, and restart Claude Code.
3. For other AI agents, copy this configuration into the agent's configuration file, such as `mcp.json`. If the file already has `mcpServers`, add only the `knowledge` entry inside it. The configuration contains your token, so don't paste it into a file you share with other people.

Record the token ID alongside the name of the integration. The token is shown only this once. Don't show it to other people. The AI can also read your private notes.

Under “Check the connection”, ask your agent to call `list_manual` with locale set to en. A list of help pages confirms the connection. For a statistics-only token, call `list_usage_metrics` with no arguments instead and check that you get a list of metrics.

Save the token somewhere safe and select **Finish setup and hide the token** before creating another token. Reload the page, find the token ID you recorded and check “Last used”. The time may stay the same for calls made close together.

Ask the AI something like “Search knowledge for notes about …”. knowledge tells the AI to read the rules in “About this site” before it writes a note, and to follow them.

Under **How to create, retry and publish a draft**, you can check which arguments to send. If you lose the response to `create_note`, retry with the same input and `idempotencyKey`. Check the draft and its audience before you ask the agent to run `publish_note`.

## When you no longer need it

Select **Manage existing tokens** at the top of the page. Under **Your tokens**, select **Revoke**. Check the token ID, permissions and last use, then select **Revoke** again to confirm. The token stops working right away.

To undo what the AI wrote, select **Undo writes**, choose a period, and check the opening lines and note IDs. Uncheck the notes you want to keep and select **Undo selected writes**. To undo everything, select **Undo all**. For notes the AI changed, the draft returns to how it was before. If the note is published, check the draft and publish it again so that readers see the restored text. Notes the AI created move to the trash, even if they're published.

## When a token is about to expire, or you want to change the permission

You can't change the expiration or the permission of a token, so replace it with a new one. You can check the expiration on the same page, under **Your tokens**.

1. Create a new token.
2. Set up the AI with the new token. For the Claude Code plugin, run command 2 under “Set up the AI” again, enter the token, and restart Claude Code. Until you restart it, it keeps using the old token.
3. Check that the AI can search notes, and then revoke the old token.

When you move from **Read and write** to **Drafts only**, the old token can still publish and delete notes until you revoke it.

## If something goes wrong

- If you're asked to confirm it's you when you create a token, log in again from the link shown, then select **Create** again in the original tab. This happens when more than 15 minutes have passed since you logged in.
- If you closed the page before copying the token, revoke it and create a new one.
- If the AI can't write notes, check whether the token is read-only.
- If the AI can write drafts but can't publish them, the token's permission is **Drafts only**. Check the draft and publish it yourself.
- If the connection suddenly stops working, check whether the token has expired.
