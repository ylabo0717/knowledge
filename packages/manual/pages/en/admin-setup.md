# Set up email and login before you start

Before others start using the service, set up email and choose who can log in. Login codes are sent by email, so set up email first.

To open the settings, open the menu, select **Admin**, and then select **Global settings**.

## Set up email

Select **Email**.

![The email settings, with numbers on the SMTP server, the sender email address, Send test email, and Save](/manual/en/admin-setup-mail.png)

1. Enter the server that sends email. For the port and encryption, use the values from the person who runs the server.
2. Enter the sender's email address.
3. Select **Send test email**, and check that the email reaches you.
4. Select **Save**.

## Choose who can log in

Select **Login**.

![The login settings, with numbers on the email domains, people logging in for the first time, and Save](/manual/en/admin-setup-login.png)

1. Enter the part after the @ in the email addresses you want to allow. If you enter `example.com`, people with an `example.com` address can log in.
2. Choose whether people logging in for the first time can start right away or must be approved by an admin.
3. Select **Save**.

When you're done, ask someone else to log in.

## If something goes wrong

- If you're asked to confirm it's you when you save, log in again from the link shown, then select **Save** again in the original tab. This happens when more than 15 minutes have passed since you logged in.
- If the test email doesn't arrive, check the reason shown on the page. Also check your spam folder.
- If you see values instead of text fields, they're set on the server. Clear the environment variable named on the page to change the values here.
- If you can no longer log in yourself, create a one-time login link on the server. The steps are in the server guide (`deploy/README.md`).

## Choose who can see email addresses

Under **General**, set **Profile email addresses** to **Only the account holder and admins** or **Everyone signed in**, then select **Save**. This also applies to the API. It does not affect sign-in or email notifications.

New installations limit visibility to the account holder and admins. Upgraded installations keep email addresses visible to everyone signed in.

Usernames are based on the part of the email address before the @ sign. Anyone who knows the domain may be able to guess the address from the username.
