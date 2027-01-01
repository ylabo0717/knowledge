# Format a note with headings and tables

Notes use Markdown. You can add headings and tables with the editor's buttons even if you don't know the Markdown syntax.

## Insert headings, tables, and other elements

Place the cursor on a blank line in the editor.

![Editor showing the Insert button and its menu](/manual/en/markdown-insert.png)

1. Select **Insert** to see what you can add. You can also type `/` on an empty line.
2. Choose an item. There are headings, tables, code, and note boxes, and also templates for things like trying something out or introducing a topic.

Tag one of your notes with “ひな形” to include its draft in the list.

If the template changes while the list is open, your input stays in place. Check the current title and the start of the body, then reopen the list and choose again.

- If the tag was removed, the note no longer appears in the list. Follow the link in the message to open the original note.
- If the scan found sensitive information or couldn’t finish, the message hides the current title and body.
- If the note was deleted or you can no longer read its draft, the message shows neither the updated content nor the link.

Select text to reveal buttons for making it bold or turning it into a link.

## Use Markdown syntax

![Preview of a heading, a list, and a table written in Markdown](/manual/en/markdown-preview.png)

1. Start a line with `## ` to make a heading. With two or more headings, readers see a table of contents.
2. Start a line with `- ` for a bulleted list, or `1. ` for numbered steps.
3. You can also make a table from a spreadsheet. Copy the cells, paste them, and select the “Convert to a table” button that appears nearby. Use a table to keep superscripts and strikethrough or “Convert to code” for literal examples. Choosing “Paste as Markdown” or closing the prompt can turn symbols into emphasis or links and notify others. Immediately after converting to a table or code, choose “Restore unformatted text” to pick another format.

Here are some common Markdown examples.

| What you type                      | Result                    |
| ---------------------------------- | ------------------------- |
| `**important**`                    | Bold text                 |
| `[link text](https://example.com)` | Link                      |
| `> quoted text`                    | Block quote               |
| `` `command` ``                    | Inline code               |
| `- [ ] to do`                      | Checkbox                  |
| `[[`                               | Choose a note to link to  |
| `@`                                | Choose a person to notify |

## Show a link to another site as a card

Put the URL on its own line with a blank line before and after, and publish the note.

![A URL from another site shown as a card, with the card numbered](/manual/en/markdown-card.png)

1. The card shows the page's title, description, site name, and image. Select it to open the page.

URLs in comments become cards in the same way. Right after you publish or post, you'll see the plain URL. Reload after a few seconds to see the card. In the editor's **Preview**, only URLs already in the published note or its comments appear as cards.

The server opens the URL to read the page, even for private notes. If the URL contains a password or key, the linked site receives it. To keep the server from opening a URL, write it as `[link text](URL)`. It then stays a regular link.

Pages the server can't read, such as those that need a login or are on a private network, stay as plain URLs.

## Add a YouTube or SharePoint video

Readers can play videos right in the note. For each video, leave a blank line before and after, and paste only the URL or code:

- YouTube: The video's URL, or the code from Share > Embed. The start position is kept.
- SharePoint or OneDrive for work or school: The URL in the address bar when the video is open (it contains `stream.aspx?id=`), or the code from Share > Embed code. URLs from Copy link can't be played in a note, so they stay as links. Open that URL first, then paste the one in the address bar.

Nothing is loaded from the video site until a reader selects the button. To watch a SharePoint video, readers need to be signed in to Microsoft 365 and have access to the video. If the video doesn't appear, select "Open in SharePoint" below it, sign in, and reload the note.

To keep a URL as a link, write `[video name](URL)`. Embed codes from personal OneDrive or other sites aren't played and appear as the text you pasted.

## See your to-dos in one place

To-dos that you write as checkboxes and haven't finished yet are collected in **Unfinished tasks** under **My notes**.

To assign a to-do to someone, write `@` and their username in it. After you publish the note, it also appears in that person's **Unfinished tasks** if they can read the note. Select **Assigned to me** or **Assigned to others** to filter by assignee.

For notes that you can edit, select the checkbox in the list to mark a to-do as done. Select it again to undo. If the note is published, other people see that the to-do is done after you publish it again from the editor.

## Choose between notes with the same title

Type `[[` followed by the title. Check the note numbers. To read a note in a new tab, click **Read** beside its number or highlight the suggestion and press Alt+Enter. Select the suggestion in the original tab to insert the link.

If several notes match `[[title]]`, the title appears as plain text. Retype `[[` followed by the title and choose a suggestion. Once a title links to a note, renaming that note and republishing your text won't switch the link to a different note. If you republish while the original note is unavailable, the link becomes plain text. Choose a suggestion to link it again.

When you open the note, titles that were missing at publication are checked again. Open a new match, choose a note number if several match, or use **Create note** if none match. If you see **Check** beside a title, select it to look up that title. If the lookup fails, use the search link beside it.

Unavailable links appear as plain text. Select the “Unavailable” message beside the text to search for that term. In a note you can edit, expand “Links to check” to jump to each occurrence.

## Troubleshooting

- If `## ` doesn't create a heading, check that you typed a space after the two number signs.
- To display a Markdown symbol as ordinary text, type `\` before it.
