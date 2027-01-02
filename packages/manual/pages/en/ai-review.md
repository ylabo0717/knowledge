# Request an AI review of your draft from the editor

Select **AI review** in the editor to have Claude Code, Codex CLI, or GitHub Copilot CLI on your own computer review your draft. Feedback arrives as suggested edits, and your draft stays the same until you apply them.

**AI review** appears in the editor only after you add the extension as described below. You don't need a token.

## What you need

- Chrome or Edge
- Claude Code, Codex CLI, or GitHub Copilot CLI. Open it once in a terminal and sign in.
- Node.js 22 or later

## Install the companion program

Select **Connect AI (MCP)** from the menu and go to **Request an AI review from the editor**.

![The “Request an AI review from the editor” section, with numbers on the download button and the command](/manual/en/ai-review-setup.png)

1. Select **Download the companion program**, then unzip `knowledge-ai-review.zip`.
2. Open the unzipped folder in a terminal and run `node install.mjs`.

You'll see `Installed the companion program.` and the names of the AI CLIs it found. You can delete the unzipped folder once the installation finishes.

## Add the extension to your browser

The command also shows where the extension folder is.

1. Open `chrome://extensions` in Chrome or `edge://extensions` in Edge, and turn on “Developer mode”.
2. Select “Load unpacked” and choose the folder shown in the terminal.
3. Go back to your knowledge tab. Select “Extensions” (the puzzle piece) in the toolbar, choose “knowledge AI review”, and select “Turn on for this site”.

When you see “Connected to the companion program”, you're ready. You can also choose your “Default AI” here.

## Request a review

Open the editor and select **AI review** below the title. To have only part of the body reviewed, select the text and choose **AI review** in the toolbar that appears.

![The AI review dialog, with numbers on what to look for, notes for the AI, the AI to ask, and the Request review button](/manual/en/ai-review-request.png)

1. Choose what to look for, if you have something in mind. If you choose nothing, the AI looks at everything.
2. Add anything the AI should know, such as who will read the note or what it's for.
3. Choose the AI to ask.
4. Select **Request review**.

You can keep writing while you wait. To stop the review, select **AI review in progress…**, then **Stop review**.

When the review finishes, you'll see how many suggested edits it made. Open **Suggested edits** and decide on each one. [Review suggested edits](/help/connect-ai).

## What the AI receives

The AI receives only the whole draft or the text you selected, plus what you entered in the dialog. It can't read files or run commands on your computer.

Claude Code and the other CLIs may send what they receive to their AI services. Remove anything you can't share outside before you request a review.

## Update or remove it

- If you see “The extension and the companion program don't match”, download and install the companion program again. Then select the reload button for “knowledge AI review” on your browser's extensions page, and reload the editor.
- To remove it, run the last command shown when you installed it, then remove the extension from your browser's extensions page.

## Troubleshooting

- If **AI review** doesn't appear, open the extension in your knowledge tab and check that you selected “Turn on for this site”.
- If the AI's CLI can't be found, install the CLI and run `node install.mjs` again. Do the same if the CLI or Node.js moves to a different location.
- If you're not signed in, open that CLI in a terminal and sign in. Setting an API key as an environment variable isn't enough.
- If the AI ends with an error, update the CLI to the latest version.
- If the review doesn't finish in time, select a shorter passage. A review stops after 10 minutes.
- If the companion program can't deliver the result, check that you're connected to your network or VPN. AI review doesn't work if you can open knowledge only through a proxy.
