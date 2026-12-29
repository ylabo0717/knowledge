# Troubleshoot missing search results and notifications

If a published note doesn't appear in search results or notifications aren't arriving, check whether the server is still processing updates.

## Check delivery status

From the menu, open **Admin** and select **Delivery status**.

![Delivery status showing the three counts for pending and failed updates](/manual/en/admin-troubleshoot-status.png)

1. **Undelivered** counts updates waiting to appear in search results or trigger notifications. If this count returns to 0 after a while and **Quarantined** is also 0, processing is working normally.
2. **Waiting for retry** counts failed updates that the server will retry automatically.
3. **Quarantined** counts updates that have failed repeatedly. The server has stopped retrying them.

## Retry a quarantined update

The table below the counts lists failed updates. Updates waiting for an automatic retry have no **Retry** button.

![Failed updates table showing the reason for failure and the Retry button](/manual/en/admin-troubleshoot-failed.png)

1. Find the quarantined update and check the type of failure. Use the server logs to identify and fix the cause.
2. Select **Retry** in that row. The update disappears from the table and counts toward **Undelivered** again.

The retry succeeded if **Undelivered** returns to 0 and the update stays out of the table. If the problem persists, the update fails again and reappears in the table.

## Troubleshooting

- If **Undelivered** keeps increasing, check whether the server's background worker has stopped. See “障害を調べる” (Investigate an outage) in the Japanese deployment guide (`deploy/README.md`).
- If only one person can't see a note, check whether the note's visibility settings grant them access.
- If only email delivery is failing, select **Send test email** in the [email and login settings](/help/admin-setup).
