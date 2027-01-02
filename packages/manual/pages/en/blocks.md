# Add callouts, code, and formulas

In the images, the left side is what you write and the right side is what readers see. You can also add callouts, code, and more by selecting **Insert** on an empty line.

## Highlight notes and warnings

![Markdown on the left and the result on the right, with a note, a warning, and a collapsible section numbered](/manual/en/blocks-boxes.png)

1. For a note, put the text between `:::message` and `:::`.
2. For a warning, put the text between `:::message alert` and `:::`.
3. To collapse a long explanation, put it between `:::details Title` and `:::`. Readers select the title to open it.

## Write code, formulas, and footnotes

![Markdown on the left and the result on the right, with code, a formula, and a footnote numbered](/manual/en/blocks-code.png)

1. Put code between lines of ` ``` `. Add something like `ts:rate.ts` to the first line to color the code for that language and show the file name.
2. Put a formula between lines of `$$`. Within a sentence, write it like `$r = u / n$`.
3. For a footnote, write `[^1]` in the text and `[^1]: explanation` on its own line. Footnotes are collected at the end of the note.

## Add a caption to an image

On the line after the image, write something like `*Booking page*`. It appears in small text below the image.

## Troubleshooting

- If the `:::` symbols appear as text, check that the closing `:::` is on its own line.
- If a formula doesn't appear, check that each `$$` is on its own line.
