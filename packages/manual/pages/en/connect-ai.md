# Connect an AI agent to your notes

Connect an AI agent such as Claude Code, and it can search notes to answer you or turn your work into a draft.

## Create a token

Select **Connect AI (MCP)** in the menu. A token is a key that lets the AI read and write notes on your behalf.

![The page for connecting AI, with numbers on the name, the permission, and the button to create a token](/manual/en/connect-ai-issue.png)

1. Enter a name that tells you where the token is used.
2. Choose a permission.
   - If the AI only needs to look things up, choose **Read only (search and view notes)**.
   - If it should also write notes, choose **Drafts only (can also create and update drafts, but not publish)**. You publish and change who can see a note yourself.
   - Choose **Read and write (can also publish, change visibility, and delete)** only if you want the AI to publish for you. It can also post comments and create books.
3. Select **Create**.

## Set up the AI

After you create the token, the commands you need are shown with the token already in them.

![The page after creating a token, with numbers on the command for Claude Code and the URL for other AI agents](/manual/en/connect-ai-setup.png)

1. For Claude Code, copy this command and run it in a terminal.
2. For other AI agents, copy the URL and the header into their settings.

The token is shown only this once. Don't show it to other people. The AI can also read your private notes.

When you're done, ask the AI something like “Search knowledge for notes about …”.

## When you no longer need it

On the same page, under **Your tokens**, select **Revoke** and then **Revoke** again to confirm. The token stops working right away.

To undo what the AI wrote, select **Undo writes**, choose a period, and select **Undo all**. For notes the AI changed, the draft returns to how it was before. If the note is published, check the draft and publish it again so that readers see the restored text. Notes the AI created move to the trash, even if they're published.

## When you want to change the permission

You can't change the permission of a token. To move from **Read and write** to **Drafts only**, create a new token, set up the AI with it, check that it connects, and then revoke the old one. Until you revoke it, the old token can still publish and delete notes.

## If something goes wrong

- If you're asked to confirm it's you when you create a token, log in again from the link shown, then select **Create** again in the original tab. This happens when more than 15 minutes have passed since you logged in.
- If you closed the page before copying the token, revoke it and create a new one.
- If the AI can't write notes, check whether the token is read-only.
- If the AI can write drafts but can't publish them, the token's permission is **Drafts only**. Check the draft and publish it yourself.
- If the connection suddenly stops working, check whether the token has expired.
