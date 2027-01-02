# Add images and files to a note

You can attach screenshots, PDFs, HTML reports, and other files anywhere in a note.

## Attach an image or file

In the editor, place the cursor where you want the attachment to appear.

![Attach images or files button in the editor](/manual/en/attachments-button.png)

1. Select **Attach files** below the body and choose a file. You can also use the paperclip button to the right of the body.

You can also drag a file into the note, or paste a copied image.

![An image dragged over the note and dropped on Drop here to attach appears in the note](/manual/en/attachments-drop.webp)

You can attach the following files. Select the ? below the body to see the size limits.

| Type      | Formats                                 |
| --------- | --------------------------------------- |
| Images    | PNG, JPEG, GIF, WebP                    |
| Videos    | MP4, MOV, WebM                          |
| Documents | PDF, Word, Excel, PowerPoint, text, CSV |
| Web pages | HTML                                    |

## Check and edit an image

When you attach an image, the editor inserts Markdown for it. Deleting that Markdown removes the image from the note. Except for GIFs, a small copy of the image appears below the Markdown so you can tell which image it refers to.

![Image Markdown in the editor, with a small copy of the image below it and Edit image and Preview highlighted](/manual/en/attachments-added.png)

1. To move the image, cut its Markdown and paste it in the new location.
2. Select **Edit image** to crop the image, add arrows, or blur part of it.
3. Select **Preview** to see the image at the size readers see.

For details, see [Add arrows or blur to an image](/help/edit-image).

## Describe an image

Image descriptions are optional. You can publish without them.

If you write a description, screen readers read it to people who can't see the image. To write one, replace `IMG_1001` in `![IMG_1001](...)` with text that says what the image shows. When you review the note before publishing, select **Write descriptions** to go back to that place.

## Choose how to display videos and documents

A PDF, Word document, or PowerPoint presentation in its own paragraph appears as a card by default. Readers can open or download a document from its card. A video in its own paragraph plays in the body by default.

When you open a PDF, Word document, or PowerPoint presentation from a note, select **Back to the source note**. The link appears only if you can still read the note and it still contains the attachment.

1. Put each video, PDF, Word document, or PowerPoint presentation on its own line. Leave a blank line between files and between a file and any explanation. If you attach several files at once and they appear as links, add a blank line between them.
2. To display a document in the body instead of a card, select **Show in the body** next to the document. If you see **Add blank lines to show in the body**, select it to separate the document from the explanation.
3. In **Preview**, play the video or use **Previous** and **Next** to turn pages. Select **Full screen** if your browser supports it. **View larger** opens the document at the current page.

To share a page, go to it and select **Copy link to this page**. Only people with access to the file can open the link.

Select **Show as a card** next to a video or document to display just that file as a card.

## Display an HTML report or slides

HTML files, such as those made with AI, are displayed in the body as they are. Charts and buttons work too, unless the server settings turn off scripts in HTML.

1. Attach the HTML file. If the note has no title, the title of the HTML is used.
2. If you add an explanation, leave a blank line between it and the file.
3. Check the result in **Preview**. Select **View larger** to fill the screen.

## Troubleshooting

- If HTML source appears as text, save the source as an `.html` file and attach the file. Source pasted into the body isn't displayed as HTML.
- If images in the HTML don't appear, embed them in the HTML file. Images on other sites or in separate files aren't loaded.
- If the button next to a file is missing, check for extra spaces or tabs at the start of the file or description line. The button stays hidden if a blank line would turn that line into code or a list.
- If the file is too large, select the ? below the body to check the limit, and reduce the file size.
- HEIC photos, such as those taken on an iPhone, can't be attached. Export them as JPEG first, for example from Preview on a Mac or Photos on Windows. On an iPhone, go to Settings > Camera > Formats and select Most Compatible to take JPEG photos from now on.
- If an upload fails, select **Retry**. If the connection was lost, keep the editor tab open and the upload retries automatically when the connection returns.
- If an image contains information you don't want to share, blur that area before publishing.
