# Let people log in with SSO

If you use an identity provider such as Entra ID or Keycloak, people can log in with those accounts.

## Register the app with your identity provider

Open **Admin** from the menu, then **Global settings**, and select **SSO**.

![The SSO settings, with numbers on the redirect URI, the issuer URL, the client ID, the connection check, and Save](/manual/en/admin-sso-form.png)

1. Select **Copy** next to **Redirect URI** and register the URI in your identity provider's admin console as the place to return to. You then get a client ID and a client secret.
2. Enter the issuer URL of the identity provider.
3. Enter the client ID and the client secret.
4. Select **Check connection** and make sure it connects.
5. Select **Save**.

For Entra ID, change **Email addresses to accept** to **Also those it doesn't report on**. You also need to set up Entra ID to send email addresses. The steps are in the server operations document (`deploy/README.md`). Don't choose this for an identity provider that lets people change their own email address, because they could log in as someone else.

## Check that you can log in

Before you log out, try logging in with SSO in another browser. If you log out first and a setting is wrong, you may not be able to fix it.

If there's already an account with the same email address as the SSO account, a verification code is sent to that address the first time that person logs in with SSO. Once they enter it on the page, they can use SSO to log in to their existing account. This keeps other people out of existing accounts.

If you haven't set any email domains in the login settings, email codes stop working once you save SSO. To keep email codes too, enter a domain in [the mail and login settings](/help/admin-setup).

## If something goes wrong

- If you see a message that a verification code couldn't be sent, check [the mail settings](/help/admin-setup).
- If **Check connection** fails, read the reason shown. A wrong issuer URL is a common cause.
- If the check succeeds but you can't log in, make sure the redirect URI matches the one you registered with the identity provider.
- If you can't confirm it's you with SSO, the identity provider may not be sending the time it checked who you are. The steps to set this up are in the server operations document (`deploy/README.md`).
- If no one can log in, issue a one-time login link on the server. The steps are in the server operations document (`deploy/README.md`).
