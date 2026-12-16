# Gmail push: read mail when it arrives, not every minute

Without this, the minute job asks Gmail for new mail for every user every minute. With it, Gmail tells Almanac
when an inbox gets mail (through Google Cloud Pub/Sub), and the minute job reads only that user's mail, plus a
safety read every 30 minutes in case a push got lost. Reminders and alarms are not touched: they still run
every minute.

One-time setup, free (Pub/Sub's free tier is far above what this sends). Use the same Google Cloud project as
the Google sign-in (Calendar and Gmail APIs already on).

1. Google Cloud console → APIs & Services → Library → **Cloud Pub/Sub API** → Enable.
2. Pub/Sub → Topics → **Create topic**, ID `gmail-new-mail` (untick "Add a default subscription").
   Copy its full name: `projects/<project-id>/topics/gmail-new-mail`.
3. On that topic → Permissions → **Add principal** `gmail-api-push@system.gserviceaccount.com`, role
   **Pub/Sub Publisher**. (This lets Gmail post to the topic.)
4. Make a long random token, for example in PowerShell:
   `-join ((48..57)+(97..122) | Get-Random -Count 40 | % {[char]$_})`
5. Pub/Sub → Subscriptions → **Create subscription**: topic `gmail-new-mail`, delivery type **Push**,
   endpoint `https://<your site>/api/gmail-push?token=<the token>`. Leave the rest as is.
6. Vercel → the project → Settings → Environment Variables (Production):
   - `GMAIL_PUSH_TOPIC` = the full topic name from step 2
   - `GMAIL_PUSH_TOKEN` = the token from step 4
   Then redeploy.

Within a minute the minute job opens a watch on every inbox that reads mail (renewed by itself every 6 days).
If the site moves to a new address, change only the subscription's endpoint (step 5).
