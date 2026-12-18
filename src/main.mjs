#!/usr/bin/env node
// Usage: node src/main.mjs <daily|check|describe|test> [--dry-run]
//   daily     post today's birthdays in #general (scheduled runs post only at 08:xx Amsterdam)
//   check     DM the report user: Slack members without a birthday, entries without a Slack member
//   describe  print the structure of the Notion source (kinds, column names, counts), no member data
//   test      DM the report user that the bot works (counts only); posts nothing in #general
// BIRTHDAY_DATE=DD-MM makes `daily` act as if today were that date (manual test runs only).
// Logs never contain names or dates: they may end up somewhere less private than Slack.
import { birthdayMessage, isBirthdayOn, isTheMorningRun, matchMembers, nowInZone, parseBirthday } from './birthdays.mjs';
import { loadEntries } from './notion.mjs';
import { generalChannel, listPeople, post, slackClient } from './slack.mjs';

const mode = process.argv[2] ?? 'daily';
const dryRun = process.argv.includes('--dry-run');
const env = process.env;

function need(...names) {
  const missing = names.filter((n) => !env[n]);
  if (missing.length) throw new Error(`Missing environment: ${missing.join(', ')}`);
}

const list = (items) => items.join(', ');

// The day to look for birthdays: today in Amsterdam, or BIRTHDAY_DATE for a test run.
function birthdayDay(now) {
  if (!env.BIRTHDAY_DATE) return now;
  const date = parseBirthday(env.BIRTHDAY_DATE);
  if (!date) throw new Error('BIRTHDAY_DATE is not a date (use DD-MM)');
  console.log(`Acting as if today were ${date.day}-${date.month}.`);
  return { ...now, ...date };
}

async function daily() {
  const now = nowInZone();
  if (env.SCHEDULE && !isTheMorningRun(env.SCHEDULE, now)) {
    console.log(`Schedule "${env.SCHEDULE}" is not the 08:00 run in Amsterdam today; skipping.`);
    return;
  }
  need('NOTION_TOKEN', 'NOTION_PAGE_ID', 'SLACK_BOT_TOKEN');
  const { entries } = await loadEntries(env.NOTION_TOKEN, env.NOTION_PAGE_ID);
  const day = birthdayDay(now);
  const today = entries.filter((e) => isBirthdayOn(e.birthday, day));
  console.log(`Read ${entries.length} entries, ${entries.filter((e) => e.birthday).length} with a birthday; ${today.length} today.`);
  if (!today.length) return;

  const slack = slackClient(env.SLACK_BOT_TOKEN);
  const { byEntry } = matchMembers(today, await listPeople(slack));
  const names = today.map((e, i) => (byEntry.has(i) ? `<@${byEntry.get(i)}>` : e.name));
  console.log(`${byEntry.size} of ${today.length} matched to a Slack member.`);
  if (dryRun) return console.log('Dry run: nothing posted.');
  const channel = env.SLACK_CHANNEL || (await generalChannel(slack));
  await post(slack, channel, birthdayMessage(names, env.BIRTHDAY_MESSAGE || undefined));
  console.log('Posted.');
}

async function check() {
  need('NOTION_TOKEN', 'NOTION_PAGE_ID', 'SLACK_BOT_TOKEN', 'SLACK_REPORT_USER');
  const { entries } = await loadEntries(env.NOTION_TOKEN, env.NOTION_PAGE_ID);
  const slack = slackClient(env.SLACK_BOT_TOKEN);
  const people = await listPeople(slack);
  const { unmatchedEntries, usersWithoutEntry } = matchMembers(entries, people);
  const missing = usersWithoutEntry.filter((u) => !u.guest);
  const noDate = entries.filter((e) => !e.birthday);

  const lines = [];
  if (missing.length) lines.push(`*Slack members not on the Notion page (${missing.length}):* ${list(missing.map((u) => u.label))}`);
  if (unmatchedEntries.length) lines.push(`*On the Notion page, no matching Slack member (${unmatchedEntries.length}):* ${list(unmatchedEntries.map((e) => e.name))}`);
  if (noDate.length) lines.push(`*On the Notion page without a readable birthday (${noDate.length}):* ${list(noDate.map((e) => e.name))}`);
  const page = env.NOTION_PAGE_URL ? `\nUpdate the page: ${env.NOTION_PAGE_URL}` : '';
  const text = lines.length
    ? `:birthday: *Birthday bot, monthly member check*\n${lines.join('\n')}\nA name that doesn't match may only be spelled differently in Slack.${page}`
    : `:birthday: Birthday bot, monthly member check: all ${people.filter((u) => !u.guest).length} Slack members have a birthday on record. :white_check_mark:`;

  console.log(`Entries ${entries.length}, without birthday ${noDate.length}, unmatched ${unmatchedEntries.length}; Slack members without entry ${missing.length}.`);
  if (dryRun) return console.log('Dry run: no DM sent.');
  await post(slack, env.SLACK_REPORT_USER, text);
  console.log('Report sent.');
}

async function describe() {
  need('NOTION_TOKEN', 'NOTION_PAGE_ID');
  const { entries, report } = await loadEntries(env.NOTION_TOKEN, env.NOTION_PAGE_ID);
  console.log(JSON.stringify({
    ...report,
    entries: entries.length,
    withBirthday: entries.filter((e) => e.birthday).length,
  }, null, 2));
}

async function test() {
  need('NOTION_TOKEN', 'NOTION_PAGE_ID', 'SLACK_BOT_TOKEN', 'SLACK_REPORT_USER');
  const { entries } = await loadEntries(env.NOTION_TOKEN, env.NOTION_PAGE_ID);
  const slack = slackClient(env.SLACK_BOT_TOKEN);
  const people = await listPeople(slack);
  const channel = env.SLACK_CHANNEL || (await generalChannel(slack));
  const text = `:birthday: Birthday bot test: I can read ${entries.length} Notion entries (${entries.filter((e) => e.birthday).length} with a birthday), see ${people.length} Slack people and found the channel to post in (<#${channel}>). This message went only to you.`;
  console.log(`Entries ${entries.length}, Slack people ${people.length}.`);
  if (dryRun) return console.log('Dry run: no DM sent.');
  await post(slack, env.SLACK_REPORT_USER, text);
  console.log('Test DM sent.');
}

const modes = { daily, check, describe, test };
if (!modes[mode]) {
  console.error(`Unknown mode "${mode}". Use one of: ${Object.keys(modes).join(', ')}`);
  process.exit(2);
}
modes[mode]().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
