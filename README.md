# kb-birthdays

Posts Kirk & Blackbeard members' birthdays in Slack **#general**, read live from the Notion page
*Leden*. No AI is involved at runtime: a small Node script (no dependencies) runs on GitHub
Actions.

## What it does

| When | What |
| ---- | ---- |
| Every day, about 08:05 Amsterdam time | If anyone has a birthday, the bot posts `Yo, @Name schijnt vandaag jarig te zijn. Doe eens lief en feliciteer een beetje!` (plural: "Yo, @A en @B schijnen …") in #general. A person is @mentioned when they match exactly one Slack member: by email first (needs the Notion page's email column and the Slack permission `users:read.email`), then by name. Otherwise the name is written out. No year or age. 29 February birthdays are posted on 28 February in other years. |
| 1st of each month, about 08:35 | The bot DMs the maintainer: Slack members (no guests) not on the Notion page, page entries with no matching Slack member, and entries without a readable birthday. Or "all good". |

## When something goes wrong

Every failure gets a plain explanation and the exact fix, sent to the maintainer
(`SLACK_REPORT_USER`) by Slack DM, and the run fails so GitHub emails too. Covered:

- a renamed or removed name/birthday column (the message lists the columns there are now and the
  command to point the bot to the new name), or a birthday column that no longer holds dates;
- the Notion connection losing access to the page, or its token being refreshed;
- Slack rejecting the token (app removed or reinstalled: then only GitHub's email reaches you),
  a missing permission, or a channel that is gone;
- Notion or Slack being down (retried 3 times first).

Weaker but working setups (an email column gone, Slack not sharing emails) show up as warnings in
the monthly check. Scheduled runs skip quietly until the tokens of an environment are stored.

## Privacy

The Notion page holds members' personal data. So:

- Only this script reads it, through a Notion connection that can read that one page.
- The repo is public, and so are its run logs: they show counts, column names and error codes,
  never names, dates or emails. Names only go to Slack.
- Tokens and IDs live in GitHub environment secrets, which only runs on `main` can use.
- Tests use made-up data.

## How the page is read

The script accepts the page as:

- a **database** (best): the title column is the name, and the birthday is the date column whose name
  looks like *geboortedatum / verjaardag / birthday*, or the only date column, or a text column with
  such a name. Override with the repo variables `NOTION_NAME_PROPERTY` / `NOTION_BIRTHDAY_PROPERTY`.
- a **page** holding a database, a table (columns found by header or by content) or lines such as
  `Jan de Vries - 12 maart 1985`. When the page holds a database with the name and birthday
  columns, only that database counts: other databases, tables and lines on the page (former
  members, contracts) are ignored. The K&B Leden page works this way: only its *Leden* database
  is read.

Dates may be `12-03-1985`, `12/3`, `1985-03-12`, `12 maart`, `March 12` and similar; numeric dates
are read day first.

## Setup

1. **Slack app.** At https://api.slack.com/apps → *Create New App* → *From a manifest*, pick the
   Kirk & Blackbeard workspace and paste `slack-app-manifest.yml`. Set the app icon to
   `assets/icon.png` (Basic Information → Display Information). Install it to the workspace
   (or request installation when the workspace requires app approval). Copy the *Bot User OAuth
   Token* (`xoxb-…`).
2. **Notion connection.** A Kirk & Blackbeard workspace owner creates an internal connection
   (Developer portal → *Internal connections* → *Create*), read content only, and adds it to the
   *Leden* page (••• → *Connections*). Copy its token.
3. **GitHub.** The repo has two environments, each with its own tokens and variables, so a test
   run can never reach the real workspace:

   | Environment | Used by | Slack | Notion |
   | ----------- | ------- | ----- | ------ |
   | `kirk-blackbeard` | the schedule; manual runs that pick it | K&B, #general | the *Leden* page |
   | `weasel-and-fox` | manual runs (the default) | Weasel & Fox, `#birthday-bot-test` | *Leden (test, birthday bot)*, made-up members |

   Tokens per environment (each command asks for the value):

   ```bash
   gh secret set SLACK_BOT_TOKEN -R weaselandfox/kb-birthdays --env kirk-blackbeard
   gh secret set NOTION_TOKEN -R weaselandfox/kb-birthdays --env kirk-blackbeard
   ```

   Also stored as secrets, so they stay out of the public run logs: `NOTION_PAGE_ID`,
   `NOTION_PAGE_URL`, `SLACK_REPORT_USER` (Slack member ID of the maintainer, who gets the
   monthly check and failure alerts: profile → ⋮ → *Copy member ID*) and, for the test channel,
   `SLACK_CHANNEL`. Plain variables: the column names `NOTION_NAME_PROPERTY` (`name`),
   `NOTION_BIRTHDAY_PROPERTY` (`Birthday`), `NOTION_EMAIL_PROPERTY` (`Email`). All are set.

4. **Test, end to end, any time.** Actions → *Birthdays* → *Run workflow*, target
   `weasel-and-fox`, dry run off:
   - `daily`: posts today's birthdays right away (no 08:00 wait). Fill in *date* (`DD-MM`) to
     act as if it were another day. *post_to* `me` (the default) sends the exact post to you
     only; `channel` posts it for real. With `me`, target `kirk-blackbeard` tests the real
     workspace end to end without anyone else seeing it.
   - `check`: the monthly DM, now.
   - `test`: a DM with counts; `describe`: the page structure.
   - `delete`: deletes one of the bot's own posts. In Slack, hover the post → ⋮ → *Copy link*,
     paste it as *message_link*, target the workspace it is in, dry run off. The bot can't
     delete other people's messages.

   Or from a terminal:

   ```bash
   gh workflow run birthdays.yml -R weaselandfox/kb-birthdays -f target=weasel-and-fox -f mode=daily -f dry_run=false -f date=25-12 -f post_to=channel
   ```

Optional variables: `SLACK_CHANNEL` (a channel ID instead of #general), `BIRTHDAY_MESSAGE`
(template with `{names}` and `{schijnt}`, which becomes schijnt or schijnen).

## Develop

```bash
npm test
NOTION_TOKEN=… NOTION_PAGE_ID=… node src/main.mjs describe
```

Modes: `daily`, `check`, `describe`, `test`, `delete`; add `--dry-run` to send nothing.

Scheduled runs fire at 06:05 and 07:05 UTC, so one of them is 08:05 in Amsterdam summer or
winter. GitHub can start a scheduled run hours late, so the bot posts from the first run between
08:00 and 22:00 Amsterdam time and leaves a marker in the Actions cache; later scheduled runs that
day find it and skip. A manual post in the channel leaves the marker too.
