# Connect an AI agent to your notes

An AI agent such as Claude Code can search your notes to answer questions or draft a note summarizing your work.

The Claude Code plugin includes skills for searching notes, creating drafts, and reviewing drafts. [See how to install and use it, with screenshots](/help/claude-code).

## Create a token

Select **Connect AI (MCP)** from the menu. The agent needs an API token to read or write notes on your behalf.

![Token settings showing the name, permission level, expiration, and Create button](/manual/en/connect-ai-issue.png)

1. Give the token a name that identifies where you'll use it.
2. Choose a permission level based on what you want the agent to do.
   - Choose **Read only (search and view notes)** for search and reading only.
   - Choose **Suggestions only (can also read drafts and suggest edits, but not change them)** to have the agent check a draft you wrote. You decide in the editor which suggestions to apply.
   - Choose **Drafts only (can also create and update drafts, but not publish)** to let the agent write drafts. You publish the notes and change their visibility yourself.
   - Choose **Read and write (can also publish, change visibility, and delete)** only if you want the agent to publish on your behalf. This also lets it post comments and create books.
3. Choose when the token expires.
   - For an agent on your own computer, keep the default of 90 days.
   - For a trial, choose 30 days.
   - For a script that needs to run without interruption, choose 365 days and schedule a replacement before the token expires.
   - Avoid **No expiration** when possible. If the token leaks, someone could keep using it until you notice.
4. Select **Create**.

Create a separate token for each place you use one. If a token leaks or you no longer need it, you can revoke it without interrupting other connections.

## Configure your AI agent

The site shows the new token and setup commands. For Claude Code, follow steps 1 and 2 in the screenshot. For other agents, use step 3.

![The page after creating a token, with numbers on the two commands for Claude Code and the configuration for other AI agents](/manual/en/connect-ai-setup.png)

1. For Claude Code, copy this command and run it in a terminal.
2. Then run this command in Claude Code, enter your token, and restart Claude Code.
3. For other AI agents, copy this configuration into the agent's configuration file, such as `mcp.json`. If the file already has `mcpServers`, add only the `knowledge` entry inside it. The configuration contains your token, so don't paste it into a file you share with other people.

### Connect Claude Desktop

To connect Claude Desktop, install an extension file. It works even if knowledge isn't open to the internet, as long as your computer can open it.

1. Under “Claude Desktop”, select **Download the extension file**.
2. In Claude Desktop, open Settings, go to Extensions, and drag the downloaded `knowledge.mcpb` onto the page.
3. Review the details, install it, and enter your token. The server URL is already filled in.

Your token is saved in your computer's credential store. The content of notes that Claude reads is sent to Claude's servers to generate answers.

To replace the token, enter the new one in the extension's settings. You don't need to install the file again.

### Check the connection

Record the token ID alongside the name of the integration. The token is shown only this once. Don't show it to other people. The AI can also read your private notes.

Under “Check the connection”, ask your agent to call `list_manual` with locale set to en. A list of help pages confirms the connection. For a statistics-only token, call `list_usage_metrics` with no arguments instead and check that you get a list of metrics.

The page where you created the token shows “Connected” the first time the token is used. Then save the token somewhere safe and select **Finish setup and hide the token** before creating another token.

After you hide the token, find the token ID you recorded and check “Last used”. The time may stay the same for calls made close together.

Ask the AI something like “Search knowledge for notes about …”. knowledge tells the AI to read the rules in “About this site” before it writes a note, and to follow them.

Under **How to create, retry and publish a draft**, you can check which arguments to send. If you lose the response to `create_note`, retry with the same input and `idempotencyKey`. Check the draft and its audience before you ask the agent to run `publish_note`.

After an agent edits a draft, **Edited by AI** appears in **My notes** and in the editor until you publish that draft or restore the version from before the edit. To see what changed, open **History** in the editor.

## Get suggested edits for a draft

You can have an agent check a draft before you publish it, and apply only the edits you agree with. The agent's suggestions don't change the draft.

If you use Claude Code, Codex CLI, or GitHub Copilot CLI, you can also request a review with a button in the editor. [Request an AI review of your draft from the editor](/help/ai-review).

Otherwise, give the agent the address of the editor and ask something like “Read this draft and suggest fixes for typos and hard-to-read sentences. Don't edit it.” When the suggestions are in, go back to the editor. **Suggested edits** appears near the tags with the number of suggestions. Select it to see each edit, with the text before and after and the reason.

![The “Suggested edits” window, with numbers on the text before and after, “Apply to draft”, “Decline” and “Mark as done”](/manual/en/connect-ai-suggestions.png)

1. The text before and after. The crossed-out text is replaced by the text next to it.
2. Select **Apply to draft** to change only that place. A published note stays the same until you publish it again.
3. Select **Decline** if you don't want the edit.
4. Select **Mark as done** if you fixed it yourself.

To decide later, close the window. You can keep editing and publishing while suggestions are waiting.

If you change the same paragraph or its heading after the edit was suggested, it shows **Needs review** and can't be applied. Select **Copy suggestion** and fix the current text yourself.

Only you and your co-editors can see the suggestions. They don't appear to readers, even after you publish the note.

## Ask for something that needs your approval

An agent can't change your profile or picture, download your notes as a ZIP, permanently delete a note, take over editing, or create and revoke tokens on its own. When you ask for one of these, it gives you a link.

1. Open the link. Log in if you're asked to.
2. Under **Review request**, check the name of the token that asked, the target, and the new values.
3. If everything looks right, select the button named after the action, such as **Change** or **Delete permanently**. If you don't recognize the request, select **Cancel**.
4. Tell the agent you're done. It picks up the result and continues.

If you lose the link, open the bell at the top of any page. Requests waiting for you are listed above your notifications, and selecting one opens the same page.

A request expires after 30 minutes. If the target changes while you're reviewing it, nothing happens. Review it again.

If the agent couldn't publish a note because it may contain secrets, you can check the text on the same page and publish it there.

Admins can use the same steps to approve or disable users, transfer notes, get the audit log, change global settings, add webhooks, and more. Don't give the AI the SMTP password or the SSO client secret. Enter them on the request page instead. A webhook's signing secret is shown only on the request page. If you share another person's private note with the AI as an admin, the view is recorded in the audit log.

The value of a new token appears only on that page. The agent doesn't receive it.

## Revoke a token or undo an agent's changes

Select **Manage existing tokens** at the top of the page. Under **Your tokens**, select **Revoke**. Check the token ID, permissions and last use, then select **Revoke** again to confirm. The token stops working right away.

To undo what the AI wrote, select **Undo writes**, choose a period, and check each note's title and number (such as `#56`). Uncheck the notes you want to keep and select **Undo selected writes**. To undo everything, select **Undo all**.

For notes the agent edited, the draft returns to its previous state. If a note is already published, review the restored draft and publish it again so readers see the restored text.

Notes the agent created move to the trash, even if they're already published.

## Replace a token before it expires or to change permissions

You can't change an existing token's expiration date or permissions. Check the expiration date under **Your tokens** after selecting **Manage existing tokens**.

1. Create a new token.
2. Configure the agent to use the new token. For the Claude Code plugin, repeat step 2 under “Configure your AI agent” with the new token. Claude Code keeps using the old token until you restart it.
3. Check that the agent can search your notes, then revoke the old token.

If you switch from **Read and write** to **Drafts only**, the old token can still publish and delete notes until you revoke it.

## Troubleshooting

- If you logged in more than 15 minutes ago, you'll need to confirm your identity when creating a token. Follow the link to log in again, return to the original tab, then select **Create** again.
- If you closed the page before copying the token, revoke it and create a new one.
- If the agent can't write notes, check whether the token has read-only access.
- If the agent can't suggest edits, create a new token with **Suggestions only** access. Tokens created before this option was added can't suggest edits, even with **Drafts only** or **Read and write** access.
- If the agent can write drafts but can't publish them, the token has **Drafts only** access. Review the draft and publish it yourself.
- If Claude Desktop says it couldn't reach knowledge, check your network or VPN. If it says the token is invalid or expired, replace the token.
- If you don't see Extensions in Claude Desktop, your Claude administrator has restricted them. Contact the administrator.
- If the agent suddenly can't connect, check whether the token has expired.
