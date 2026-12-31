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

## Choose between notes with the same title

Type `[[` followed by the title. Check the note numbers. To read a note in a new tab, click **Read** beside its number or highlight the suggestion and press Alt+Enter. Select the suggestion in the original tab to insert the link.

If several notes match `[[title]]`, the title appears as plain text. Retype `[[` followed by the title and choose a suggestion. Once a title links to a note, renaming that note and republishing your text won't switch the link to a different note. If you republish while the original note is unavailable, the link becomes plain text. Choose a suggestion to link it again.

When you open the note, titles that were missing at publication are checked again. Open a new match, choose a note number if several match, or use **Create note** if none match. If you see **Check** beside a title, select it to look up that title. If the lookup fails, use the search link beside it.

Unavailable links appear as plain text. Select the “Unavailable” message beside the text to search for that term. In a note you can edit, expand “Links to check” to jump to each occurrence.

## Troubleshooting

- If `## ` doesn't create a heading, check that you typed a space after the two number signs.
- To display a Markdown symbol as ordinary text, type `\` before it.
