# Edit, restore, or delete a published note

You can edit a published note at any time. The version history keeps earlier versions so you can restore one if you make a mistake.

## Edit a published note

Open your note. The posted and updated times and the times in version history use the time zone set by an admin. The default is Japan time.

![Edit and History on a note you own](/manual/en/edit-and-delete-read.png)

1. Select **Edit** to open the editor.
2. Select **History** to review previous changes. On a phone, select **More actions** first.

To continue a long note, select **Edit** below the body. The editor opens at the end of the body.

When you finish editing, select **Review changes** in the editor.

![Changes highlighted for review and the Publish to everyone button](/manual/en/edit-and-delete-changes.png)

1. Check the highlighted changes.
2. Select **Publish to everyone** to share your edits. Until then, readers see the previous version.

## Restore an earlier version

Select **History** and choose the version you want to restore.

![An earlier version with the Restore this version button highlighted](/manual/en/edit-and-delete-restore.png)

1. Select **Restore this version**, then select it again to confirm. The selected version replaces your draft.

If the draft changes after you open the version, the restore stops. Review the latest draft in the editor and select the version again from **History**.

Readers still see the published version. To share the restored text, select **Review changes** in the editor and publish the note.

## Delete a note

When you select **Move to trash** below the body in the editor, the note goes to the trash and others can no longer see it. Open the trash from the menu. Use the opening text to tell notes with the same title apart. If the opening text also matches, the note number (such as `#56`) appears.

If someone restores the note or changes its readers or co-editors in another window, reload the page and check the note again before moving it to the trash.

![Restore and Permanently delete options in the trash](/manual/en/edit-and-delete-trash.png)

Moving a daily note to the trash frees up its date. If the original date appears, select the checkbox next to it before you select **Restore** to restore it as your daily note. If another note already has that date, leave the checkbox cleared to restore the old note as a regular note.

1. Select **Restore**. If a confirmation dialog appears, check who can read the note and select **Restore** again. Existing links and bookmarks work again immediately.
2. Select **Permanently delete** to delete the note immediately. You can't undo this action.

After 30 days in the trash, the site permanently deletes the note.

## Download your notes

In Settings, select **Download my notes**. Choose **All my notes** or **Select notes**, check the notes you want, then select **Download**.

Filter by title and body, tag, or publication status. Changing filters keeps your selection. You can uncheck selected notes even when they are outside the current list.

Extract the ZIP and open each folder’s `README.md` in the Markdown preview in VS Code. Keep the `files` folder beside it so images display. Attachments you cannot access are omitted.

For two or more notes, look up the /notes/ path from a link in the top-level `index.md` and open the matching `README.md`. Title-only links remain unchanged to avoid confusing notes with the same title. The index is omitted if notes and attachments fill all 65,535 file slots.

The ZIP includes the latest saved version of notes you own across all visibility levels, except notes in the trash. Check before sharing it because it can include unpublished drafts and edits.

## Troubleshooting

- You can’t publish or confirm while the note, its links, or its relations to other notes are being checked. If a check fails, select **Check again** or **Check relations again**.
- If readers can't see your edits, check that you published them from **Review changes**.
- If **Edit** is missing, the note belongs to someone else. Leave a comment to suggest a change.
