# Find out why search or notifications aren't updated

If a published note doesn't show up in search or notifications don't arrive, you can check whether processing on the server has stopped.

## Check the status

Open **Admin** from the menu, then **Delivery status**.

![The delivery status page, with numbers on the counts for undelivered, waiting for retry, and quarantined](/manual/en/admin-troubleshoot-status.png)

1. **Undelivered** is the number of changes still to be applied to search and notifications. If it goes back to 0 after a while, everything is fine.
2. **Waiting for retry** is the number of changes that failed and will be tried again later.
3. **Quarantined** is the number of changes that failed many times and are no longer tried automatically.

## Retry what failed

Changes that failed are listed in the table below the counts.

![The table of failures, with numbers on the reason and Retry](/manual/en/admin-troubleshoot-failed.png)

1. Look at the reason, then find and fix the cause using the server logs.
2. Select **Retry**. When it succeeds, the row goes away.

## If something goes wrong

- If **Undelivered** keeps growing, check whether the program that does this work on the server (worker) has stopped. The steps are in the server operations document (`deploy/README.md`).
- If only one person can't see a note, the cause may be who can read it, not a failure. Check the note's visibility.
- If only emails don't arrive, select **Send test email** in [the mail and login settings](/help/admin-setup).
