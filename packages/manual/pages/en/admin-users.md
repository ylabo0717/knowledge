# Approve people, make them admins, or disable accounts

To see everyone who uses the service, open the menu and select **Admin**. Everyone who has logged in is listed under **Users**.

## Approve a new person

If approval is required, admins get an email when someone logs in for the first time. That person can't use the service until you approve them.

![People waiting for approval, with numbers on Pending approval, Approve, and Reject](/manual/en/admin-users-pending.png)

1. Select **Pending approval** to show only the people who are waiting.
2. Check the name and email address, and select **Approve**.
3. If you don't recognize the person, select **Reject**. They aren't notified.

## Make someone an admin or disable an account

Search by name or email address to find a person quickly.

![The list of users, with numbers on search, Make admin, Disable, and Revoke access](/manual/en/admin-users-list.png)

On a phone, check the username above the buttons. If two people have the same name, match the username in the confirmation dialog too.

1. Enter a name or an email address and select **Search**.
2. Select **Make admin** to let the person use these pages. They can also read other people's private notes.
3. Select **Disable** to stop the person from logging in right away. Use this for people who no longer use the service.
4. Select **Revoke access** to log the person out on every device and stop all their existing API tokens from working. Use this when someone loses a device or an API token may have leaked.

Notes and comments that the person published stay available. Select **Enable** to let them log in again. To hand a disabled person's notes to someone else, select **Transfer notes**.

![Transfer dialog with one of two notes selected and one remaining](/manual/en/admin-users-transfer.png)

1. Choose the notes and books to transfer. Use **Select all** to select everything or clear the selection. Notes you cannot read show a number instead of a title.
2. Choose a recipient. Check the username, the selected counts, how many notes have unpublished changes, and how many items will remain. Then confirm.
3. To assign more items to someone else, choose **Transfer remaining items** and select the items and recipient again.

Selecting a book does not transfer ownership of its chapters. Select the individual notes as well to transfer them. Private books stay with the original owner. Chapter order and access to each note stay the same. If the new owner cannot read the full table of contents, nothing is transferred. Choose someone who can read the full table of contents. If it needs editing and the original owner is allowed to log in again, enable their account, ask them to edit it, then disable the account before retrying.

After you select **Revoke access**, the person can log in again right away unless their account is disabled. If you use SSO, also sign them out at your identity provider. Otherwise, the lost device can log in again. When you enable a disabled account, its old API tokens work again. To prevent that, revoke access before you enable it.

Every change is recorded in the **Audit log**. It also records what people do with their own accounts, such as linking an SSO account, issuing or revoking API tokens, and exporting notes.

Filter the audit log by username, action or date range. To find a note transfer, enter the username of either the previous owner or the recipient. Open **Transferred note IDs** to check the notes. Older entries do not include IDs.

If someone enters a wrong login code more than 10 times in 24 hours, their logins are paused, and the audit log records that too. If it wasn't them, someone else may have tried to log in as them.

## Download everyone's public notes

Use **Download public notes** in the admin area to save the published versions as Markdown in a ZIP. Restricted and private notes, drafts and attachments are excluded.

## If something goes wrong

- If you're asked to confirm it's you when you approve someone, re-enable an account, or change someone's role, log in again from the link shown, then try again in the original tab. This happens when more than 15 minutes have passed since you logged in. The same applies when you read someone else's private note or transfer notes.
- If a person isn't in the list, they haven't logged in yet.
