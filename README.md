# kb-birthdays

Posts Kirk & Blackbeard members' birthdays in Slack **#general**, read live from the Notion page
*Leden*. No AI is involved at runtime: a small Node script (no dependencies) runs on GitHub
Actions.

## What it does

| When | What |
| ---- | ---- |
| Every day, about 08:05 Amsterdam time | If anyone has a birthday, the bot posts `:birthday: Happy birthday @Name! :tada:` in #general. A name is @mentioned when it matches exactly one Slack member, otherwise it is written out. No year or age. 29 February birthdays are posted on 28 February in other years. |
| 1st of each month, about 08:35 | The bot DMs the maintainer: Slack members (no guests) not on the Notion page, page entries with no matching Slack member, and entries without a readable birthday. Or "all good". |

## Privacy

The Notion page holds members' personal data. So:

- Only this script reads it, through a Notion connection that can read that one page.
- Logs (GitHub Actions) show counts only, never names or dates. Names only go to Slack.
- Tokens live in GitHub secrets.
- Tests use made-up data.

## How the page is read

The script accepts the page as:

- a **database** (best): the title column is the name, and the birthday is the date column whose name
  looks like *geboortedatum / verjaardag / birthday*, or the only date column, or a text column with
  such a name. Override with the repo variables `NOTION_NAME_PROPERTY` / `NOTION_BIRTHDAY_PROPERTY`.
- a **page** holding a database, a table (columns found by header or by content) or lines such as
  `Jan de Vries - 12 maart 1985`.

Dates may be `12-03-1985`, `12/3`, `1985-03-12`, `12 maart`, `March 12` and similar; numeric dates
are read day first.

## Setup

1. **Slack app.** At https://api.slack.com/apps → *Create New App* → *From a manifest*, pick the
   Kirk & Blackbeard workspace and paste `slack-app-manifest.yml`. Install it to the workspace
   (or request installation when the workspace requires app approval). Copy the *Bot User OAuth
   Token* (`xoxb-…`).
2. **Notion connection.** A Kirk & Blackbeard workspace owner creates an internal connection
   (Developer portal → *Internal connections* → *Create*), read content only, and adds it to the
   *Leden* page (••• → *Connections*). Copy its token.
3. **GitHub.** Secrets and variables:

   ```bash
   gh secret set SLACK_BOT_TOKEN -R weaselandfox/kb-birthdays
   gh secret set NOTION_TOKEN -R weaselandfox/kb-birthdays
   gh variable set SLACK_REPORT_USER -R weaselandfox/kb-birthdays --body U0XXXXXXX
   ```

   `SLACK_REPORT_USER` is the Slack member ID of whoever gets the monthly check (Slack profile →
   ⋮ → *Copy member ID*). `NOTION_PAGE_ID` and `NOTION_PAGE_URL` are already set.

4. **Test.** Actions → *Birthdays* → *Run workflow*: `describe` (structure only), then `test` with
   dry run off (a DM to you only), then `check`.

Optional variables: `SLACK_CHANNEL` (a channel ID instead of #general), `BIRTHDAY_MESSAGE`
(template with `{names}`, e.g. `:birthday: Gefeliciteerd {names}! :tada:`).

## Develop

```bash
npm test
NOTION_TOKEN=… NOTION_PAGE_ID=… node src/main.mjs describe
```

Modes: `daily`, `check`, `describe`, `test`; add `--dry-run` to send nothing.

Scheduled runs fire at 06:05 and 07:05 UTC; the script posts only from the one that is 08:xx in
Amsterdam, so daylight saving time needs no change.
