# Set up email and login before you start

Set up email before inviting anyone to log in. The site sends login codes by email, so you'll need to check that email works before choosing who can log in.

From the menu, open **Admin** and select **Global settings**.

## Set up outgoing email

Select **Email**.

![Email settings showing the SMTP server, sender address, Send test email, and Save](/manual/en/admin-setup-mail.png)

1. Enter the address of your outgoing mail server. Ask your mail server administrator which port and encryption method to use.
2. Enter the sender's email address.
3. Select **Send test email** and check that the message arrives in your inbox.
4. Select **Save**.

## Choose who can log in

Select **Login**.

![Login settings showing allowed domains, approval for new users, and Save](/manual/en/admin-setup-login.png)

1. Enter the email domain you want to allow. This is the part after the @ sign. For example, enter `example.com` to allow addresses ending in `@example.com`.
2. Choose whether new users can start using the site as soon as they log in or need an admin's approval first.
3. Select **Save**.

To tell people who enter an address that isn't allowed which addresses work or who to ask, fill in **Message shown when an email address is rejected**. People who aren't logged in can see this message.

Ask someone else to try logging in to check your settings.

## Troubleshooting

- If you're asked to confirm it's you when you save, log in again from the link shown, then select **Save** again in the original tab. This happens when more than 15 minutes have passed since you logged in.
- If the test email doesn't arrive, check the reason shown on the page. Also check your spam folder.
- If you see values instead of text fields, they're set on the server. Clear the environment variable named on the page to change the values here.
- If you can no longer log in yourself, create a one-time login link on the server. The steps are in the server guide (`deploy/README.en.md`).

## Choose the time zone

Dates and times appear in Japan time at first. To use another region, type a region or time zone name (such as `New_York` or `Eastern`) in **Time zone** under **General**, choose a match, then select **Save**.

![Global settings showing Time zone and the suggestion America/New_York (Eastern Time)](/manual/en/admin-setup-time-zone.png)

Everyone sees dates and times in this time zone. It also sets the date of “Today's note” and the daily counts in contributions and usage. Daily counts made before the change keep the previous time zone.

## Choose how links to other sites appear

In notes and comments, a line with only a URL appears as a card with the linked page's title and image. To create the card, the server opens the linked page.

If you don't want the server to connect to other sites, set **Links to other sites** under **General** to **Show as URLs**, then select **Save**. Existing cards also go back to plain URLs.

To stop only certain sites from appearing as cards, enter them in **Sites not shown as cards**, one per line, like `example.com`, then select **Save**. The server stops connecting to those sites and their subdomains.

## Choose who can see email addresses

Under **General**, set **Profile email addresses** to **Only the account holder and admins** or **Everyone signed in**, then select **Save**. This also applies to the API. It does not affect sign-in or email notifications.

New installations limit visibility to the account holder and admins. Upgraded installations keep email addresses visible to everyone signed in.

Usernames are based on the part of the email address before the @ sign. Anyone who knows the domain may be able to guess the address from the username. Anyone who already knows an address can find out whose it is when choosing who can read a note.
