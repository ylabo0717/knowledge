# Set up single sign-on (SSO)

With SSO, people can log in using an existing account with an identity provider such as Entra ID or Keycloak.

## Register the app with your identity provider

From the menu, open **Admin**, select **Global settings**, then select **SSO**.

![SSO settings showing the redirect URI, issuer URL, client ID, Check connection, and Save](/manual/en/admin-sso-form.png)

1. Select **Copy** next to **Redirect URI**. In your identity provider's admin console, register the app using the URI you copied as its redirect URI. The provider issues a client ID and a client secret.
2. Return to the SSO settings in knowledge and enter your provider's issuer URL.
3. Enter the client ID and client secret.
4. Select **Check connection** and verify that the test succeeds.
5. Select **Save**.

For Entra ID, set **Email addresses to accept** to **Also those it doesn't report on**. Configure Entra ID to send email addresses to knowledge as well. See “Entra ID Settings” in the deployment guide (`deploy/README.en.md`).

Don't select this option if your identity provider lets users change their own email addresses. They could enter someone else's address and log in as that person.

## Test SSO before logging out

Stay logged in to knowledge in the browser you used for setup. Try logging in with SSO in another browser. If you log out first and a setting is wrong, you may lose access to the admin pages.

If your SSO email address matches an existing account, you'll receive a verification code at that address the first time you log in with SSO. Enter the code to link the accounts. This one-time check helps prevent someone else from accessing your existing account.

If the list of allowed email domains is empty when you save your SSO settings, users can no longer log in with email codes. To keep both login methods available, enter a domain in the [email and login settings](/help/admin-setup).

## Troubleshooting

- If the site can't send a verification code, check the [email settings](/help/admin-setup).
- If **Check connection** fails, read the error message. An incorrect issuer URL is a common cause.
- If the connection succeeds but login fails, check that the redirect URI exactly matches the one you registered with the provider.
- If you can't confirm your identity with SSO, your provider may be omitting the authentication time. See “Requiring Multi-Factor Authentication for Administrators” in the deployment guide (`deploy/README.en.md`).
- If no one can log in, generate a one-time login link on the server. See “Logging in Without Email” in the deployment guide (`deploy/README.en.md`).
