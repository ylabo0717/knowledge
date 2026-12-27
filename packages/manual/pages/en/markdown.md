# Format a note with headings and tables

You write notes in Markdown. You don't need to remember the symbols, because you can add headings and tables with a button.

## Use the button

In the text area, select an empty line.

![The editor with the Insert list open, with numbers on Insert and the list](/manual/en/markdown-insert.png)

1. Select **Insert** to see what you can add. You can also type `/` on an empty line.
2. Choose an item. There are headings, tables, code, and note boxes, and also templates for things like trying something out or introducing a topic.

When you select some text, buttons appear for making it bold or turning it into a link.

## Type the symbols

![Text written with symbols, shown in Preview, with numbers on a heading, a list, and a table](/manual/en/markdown-preview.png)

1. Start a line with `## ` to make a heading. With two or more headings, readers see a table of contents.
2. Start a line with `- ` for a bulleted list, or `1. ` for numbered steps.
3. You can also make a table from a spreadsheet. Copy the cells, paste them, and select the “Convert to a table” button that appears nearby. Use a table to keep superscripts and strikethrough or “Convert to code” for literal examples. Choosing “Paste as Markdown” or closing the prompt can turn symbols into emphasis or links and notify others. Immediately after converting to a table or code, choose “Restore unformatted text” to pick another format.

These are the symbols you're likely to use most.

| What you type                      | What you get                   |
| ---------------------------------- | ------------------------------ |
| `**important**`                    | Bold                           |
| `[link text](https://example.com)` | Link                           |
| `> quoted text`                    | Quote                          |
| `` `command` ``                    | Code                           |
| `- [ ] to do`                      | Checkbox                       |
| `[[`                               | Choose another note to link to |
| `@`                                | Choose a person to notify      |

## Choose between notes with the same title

Type `[[` followed by the title. Check the note numbers. To read a note in a new tab, click **Read** beside its number or highlight the suggestion and press Alt+Enter. Select the suggestion in the original tab to insert the link.

If several notes match `[[title]]`, the title appears as plain text. Retype `[[` followed by the title and choose a suggestion. Once a title links to a note, renaming that note and republishing your text won't switch the link to a different note. If you republish while the original note is unavailable, the link becomes plain text. Choose a suggestion to link it again.

When you open the note, titles that were missing at publication are checked again. Open a new match, choose a note number if several match, or use **Create note** if none match. If you see **Check** beside a title, select it to look up that title. If the lookup fails, use the search link beside it.

Unavailable links appear as plain text. Select the “Unavailable” message beside the text to search for that term. In a note you can edit, expand “Links to check” to jump to each occurrence.

## If something goes wrong

- If `## ` doesn't make a heading, check that there's a space after the symbols.
- To show a symbol as it is, put `\` in front of it.
