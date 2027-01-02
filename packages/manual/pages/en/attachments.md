# Add images and files to a note

You can attach screenshots, PDFs, and other files anywhere in a note.

## Attach an image or file

In the editor, place the cursor where you want the attachment to appear.

![Attach images or files button in the editor](/manual/en/attachments-button.png)

1. Select **Attach images or files** and choose a file.

You can also drag a file into the note or paste an image from the clipboard.

## Check and edit an image

When you attach an image, the editor inserts Markdown for it. Deleting that Markdown removes the image from the note. Except for GIFs, a small copy of the image appears below the Markdown so you can tell which image it refers to.

![Image Markdown in the editor, with a small copy of the image below it and Edit image and Preview highlighted](/manual/en/attachments-added.png)

1. To move the image, cut its Markdown and paste it in the new location.
2. Select **Edit image** to crop or rotate the image, add arrows, circles, numbers, or short text, or blur part of it.
3. Select **Preview** to see the image at the size readers see.

If a photo is sideways, select **Rotate 90° right** in the editing window. To add step numbers, select **Number**, then select each spot on the image in order. To add a short label, select **Text**, enter the text in the box, then select a spot on the image. Drag a number or label to move it.

When you select **Arrow**, **Box**, or **Circle**, you can choose the line width and color. Changing them doesn't affect lines already on the image. With **Circle** selected, drag over the image to draw an oval that fits the area. If the width and height are nearly equal, you get a perfect circle.

Animated PNG and WebP images can't be edited here because editing would remove the animation. Keep the original image to preserve the motion.

After blurring part of an image, select **View actual size**. The view centers on the last area you blurred. Scroll around it to check for any text you meant to hide. To adjust the area, select **Back to editing**.

**Apply changes** replaces only the image you edited. If the original file path still appears in the note, the editor shows how many times it appears, including in links and code. Select **Next original image** to decide which other occurrences to edit. Check them before reopening the editor.

Readers see the original image until you publish again. Past versions and other notes keep their original images.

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

## Troubleshooting

- If the button next to a file is missing, check for extra spaces or tabs at the start of the file or description line. The button stays hidden if a blank line would turn that line into code or a list.
- If the file is too large, check the size limit below the editor and reduce the file size.
- HEIC photos, such as those taken on an iPhone, can't be attached. Export them as JPEG first, for example from Preview on a Mac or Photos on Windows. On an iPhone, go to Settings > Camera > Formats and select Most Compatible to take JPEG photos from now on.
- If an upload fails, select **Retry**. If the connection was lost, keep the editor tab open and the upload retries automatically when the connection returns.
- If an image contains information you don't want to share, blur that area before publishing.
