# Approve users, manage admin access, and disable accounts

Open **Admin** from the menu. The **Users** section lists everyone who has logged in at least once.

## Approve new users

If the site requires approval, admins receive an email when someone logs in for the first time. The new user can't use the site until an admin approves their account.

![Pending users with the Pending approval filter and the Approve and Reject buttons](/manual/en/admin-users-pending.png)

1. Select **Pending approval** to see only users awaiting approval.
2. Check the name and email address. If you recognize the person, select **Approve**.
3. If you don't recognize the person, select **Reject**. They won't receive a notification. They also can't create a new account with an address that differs only after a plus sign. If you reject someone by mistake, select **Enable**.

## Manage roles and account access

Find the user, then choose the action you need.

![User list showing Search, Make admin, Disable, and Revoke access](/manual/en/admin-users-list.png)

On a phone, check the username above the buttons. If two people have the same name, match the username in the confirmation dialog too.

1. Enter a name or email address and select **Search**.
2. Select **Make admin** to give the user access to the admin pages. They'll also be able to read other people's private notes.
3. Select **Disable** when someone no longer needs their account. This immediately prevents them from logging in. They also can't create a new account with an address that differs only after a plus sign, such as `taro+work@example.com`. If they already have another account, disable that one too.
4. If someone loses a device or an API token may have leaked, select **Revoke access**. This logs the user out on every device and invalidates all their existing API tokens. It also unlinks any SSO account they linked later. Linking it again requires a verification code sent by email.

Disabling an account leaves the user's published notes and comments in place, with the name shown as “Former user.” Select **Transfer notes** to transfer their notes to someone else. Select **Enable** to let the user log in again.

![Transfer dialog with one of three notes selected and two remaining](/manual/en/admin-users-transfer.png)

1. Choose the notes and books to transfer. Use **Select all** to select everything or clear the selection. Notes you cannot read show a number instead of a title.
2. Choose a recipient. Check the username, the selected counts, how many notes have unpublished changes, and how many items will remain. Then confirm.
3. To assign more items to someone else, choose **Transfer remaining items** and select the items and recipient again.

The new owner continues from the published content. Unpublished changes and past versions that were never shown to others aren't transferred. They stay with the original owner as an unpublished note, which that person can see if you enable their account again. A co-editor can already see everything in the note, so everything is transferred to them.

Selecting a book does not transfer ownership of its chapters. Select the individual notes as well to transfer them. Private books stay with the original owner. Chapter order and access to each note stay the same. If the new owner cannot read the full table of contents, nothing is transferred. Choose someone who can read the full table of contents. If it needs editing and the original owner is allowed to log in again, enable their account, ask them to edit it, then disable the account before retrying.

After you select **Revoke access**, the user can log back in immediately if their account is enabled. However, if your site has no email settings, anyone who isn't an admin can't log in with an SSO account that was unlinked. They can link it again after you set up email. If you use SSO, also sign the user out at the identity provider to prevent anyone from logging in again on a lost device.

Disabling an account alone leaves its API tokens intact. Any unexpired tokens will work again when you enable the account. To prevent this, select **Revoke access** before you enable it.

The **Audit log** records all these changes. It also records actions users take themselves, such as linking an SSO account, creating or revoking API tokens, and exporting notes.

Filter the audit log by username, action or date range. To find a note transfer, enter the username of either the previous owner or the recipient. Open **Transferred note IDs** to check the notes. Older entries do not include IDs.

If someone enters an incorrect login code more than 10 times in 24 hours, the site temporarily blocks login by email code for that account. The audit log records the block. If the user doesn't recognize the attempts, someone else may have tried to log in as them.

## Download everyone's public notes

Use **Download public notes** in the admin area to save the published versions as Markdown in a ZIP. Restricted and private notes, drafts and attachments are excluded.

## Troubleshooting

- If you logged in more than 15 minutes ago, you'll need to confirm your identity when you select **Approve**, **Enable**, **Make admin**, or **Make member**. The same applies when you read someone else's private note or transfer notes. Follow the link to log in again, then retry the action in the original tab.
- If you can't find a user by searching, they haven't logged in yet.
