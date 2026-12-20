#!/usr/bin/env node
// Usage: node src/main.mjs <daily|check|describe|test> [--dry-run]
//   daily     post today's birthdays in #general (scheduled runs post only at 08:xx Amsterdam)
//   check     DM the report user: Slack members without a birthday, entries without a Slack member
//   describe  print the structure of the Notion source (kinds, column names, counts), no member data
//   test      DM the report user that the bot works (counts only); posts nothing in #general
//   delete    delete one of the bot's own posts, given its Slack message link (MESSAGE_LINK)
// BIRTHDAY_DATE=DD-MM makes `daily` act as if today were that date (manual test runs only).
// POST_TO=me makes `daily` send its post to the report user instead of the channel.
// Logs never contain names or dates: the repo and its run logs are public.
// When a run fails, the report user (the app's maintainer) gets a Slack DM saying what went wrong
// and how to fix it, and the run fails so GitHub emails too.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { birthdayMessage, isBirthdayOn, isPostingTime, matchMembers, nowInZone, parseBirthday } from './birthdays.mjs';
import { loadEntries } from './notion.mjs';
import { Problem, setupProblem } from './problems.mjs';
import { generalChannel, listPeople, parseMessageLink, post, remove, slackClient } from './slack.mjs';

const mode = process.argv[2] ?? 'daily';
const dryRun = process.argv.includes('--dry-run');
const env = process.env;

function need(...names) {
  const missing = names.filter((n) => !env[n]);
  if (missing.length) throw setupProblem(missing);
}

// Scheduled runs before the tokens are stored (the app awaiting approval) skip quietly.
function setUpYet() {
  if (env.EVENT === 'schedule' && !env.NOTION_TOKEN && !env.SLACK_BOT_TOKEN) {
    console.log('Not set up yet (no tokens in this environment); skipping.');
    return false;
  }
  return true;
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
  if (env.SCHEDULE) {
    if (!isPostingTime(now)) {
      console.log(`It is ${now.hour}:${String(now.minute).padStart(2, '0')} in Amsterdam, outside 08:00-22:00; skipping.`);
      return;
    }
    // The workflow restores a marker when today's post went out already (an earlier scheduled
    // run, or a manual one): GitHub can start the second scheduled run hours late.
    if (env.ALREADY_POSTED === 'true') {
      console.log("Today's birthdays were posted already; skipping.");
      return;
    }
  }
  if (!setUpYet()) return;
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
  const channel = env.SLACK_CHANNEL || (await generalChannel(slack));
  console.log('Found the channel to post in.');
  if (dryRun) return console.log('Dry run: nothing posted.');
  const message = birthdayMessage(names, env.BIRTHDAY_MESSAGE || undefined);
  // POST_TO=me (manual runs): the exact post goes to the report user instead, to test end to end.
  if (env.POST_TO === 'me') {
    need('SLACK_REPORT_USER');
    await post(slack, env.SLACK_REPORT_USER, `_Test: this would be posted in <#${channel}>:_\n${message}`);
    return console.log('Posted to the report user only (test).');
  }
  await post(slack, channel, message);
  mkdirSync('.posted', { recursive: true });
  writeFileSync('.posted/today', 'posted\n'); // the workflow saves this marker for later runs
  console.log('Posted.');
}

async function check() {
  if (!setUpYet()) return;
  need('NOTION_TOKEN', 'NOTION_PAGE_ID', 'SLACK_BOT_TOKEN', 'SLACK_REPORT_USER');
  const { entries, report } = await loadEntries(env.NOTION_TOKEN, env.NOTION_PAGE_ID);
  const slack = slackClient(env.SLACK_BOT_TOKEN);
  const people = await listPeople(slack);
  const { unmatchedEntries, usersWithoutEntry } = matchMembers(entries, people);
  const missing = usersWithoutEntry.filter((u) => !u.guest);
  const noDate = entries.filter((e) => !e.birthday);

  const lines = [];
  if (missing.length) lines.push(`*Slack members not on the Notion page (${missing.length}):* ${list(missing.map((u) => u.label))}`);
  if (unmatchedEntries.length) lines.push(`*On the Notion page, no matching Slack member (${unmatchedEntries.length}):* ${list(unmatchedEntries.map((e) => e.name))}`);
  if (noDate.length) lines.push(`*On the Notion page without a readable birthday (${noDate.length}):* ${list(noDate.map((e) => e.name))}`);
  if (people.length && !people.some((u) => u.email)) report.warnings.push("Slack doesn't share members' email addresses with the bot (permission users:read.email missing), so members are matched by name only.");
  for (const w of report.warnings) lines.push(`:warning: ${w}`);
  const page = env.NOTION_PAGE_URL ? `\nUpdate the page: ${env.NOTION_PAGE_URL}` : '';
  const text = lines.length
    ? `:birthday: *Birthday bot, monthly member check*\n${lines.join('\n')}\nA name that doesn't match may only be spelled differently in Slack.${page}`
    : `:birthday: Birthday bot, monthly member check: all ${people.filter((u) => !u.guest).length} Slack members have a birthday on record. :white_check_mark:`;

  console.log(`Entries ${entries.length}, without birthday ${noDate.length}, unmatched ${unmatchedEntries.length}; Slack members without entry ${missing.length}; warnings ${report.warnings.length}.`);
  if (dryRun) return console.log('Dry run: no DM sent.');
  await post(slack, env.SLACK_REPORT_USER, text);
  console.log('Report sent.');
}

async function describe() {
  need('NOTION_TOKEN', 'NOTION_PAGE_ID');
  const { entries, report } = await loadEntries(env.NOTION_TOKEN, env.NOTION_PAGE_ID);
  console.log(JSON.stringify({
    ...report,
    skipped: report.skipped.length,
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

// Deletes one of the bot's own posts. The link comes from the run's inputs (not its env), so it
// stays out of the public log.
async function deletePost() {
  need('SLACK_BOT_TOKEN');
  const inputs = env.GITHUB_EVENT_PATH ? JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8')).inputs ?? {} : {};
  const target = parseMessageLink(env.MESSAGE_LINK || inputs.message_link);
  if (!target) {
    throw new Problem(
      'No Slack message link given, or it is not one.',
      'In Slack, hover the bot\'s message → ⋮ → Copy link, then run the workflow with mode `delete`, that link as message_link and dry run off.',
    );
  }
  if (dryRun) return console.log('Dry run: the message was not deleted.');
  await remove(slackClient(env.SLACK_BOT_TOKEN), target);
  console.log('Deleted.');
}

// Tells the maintainer what failed and how to fix it, by Slack DM when Slack still works.
async function reportFailure(err) {
  const problem = err instanceof Problem
    ? err
    : new Problem(`Unexpected error: ${err.message}`, 'Check the run log; if the cause is unclear, rerun it once (it may be temporary).');
  console.error(problem.message);
  console.error(`How to fix: ${problem.fix}`);
  const where = env.TARGET_ENV ? ` (${env.TARGET_ENV})` : '';
  const missed = mode === 'daily' && !dryRun
    ? "\nToday's birthdays may not have been posted: after fixing, run it again with mode `daily`, dry run off."
    : '';
  const text = `:warning: *Birthday bot${where}: the ${mode} run failed*\n${problem.message}\n*How to fix:* ${problem.fix}${missed}${env.RUN_URL ? `\nRun log: ${env.RUN_URL}` : ''}`;
  if (problem.canDm && env.SLACK_BOT_TOKEN && env.SLACK_REPORT_USER && !dryRun) {
    try {
      await post(slackClient(env.SLACK_BOT_TOKEN), env.SLACK_REPORT_USER, text);
      console.error('Sent this to the report user by Slack DM.');
    } catch (dmErr) {
      console.error(`Could not DM the report user: ${dmErr.message}`);
    }
  }
  process.exit(1); // GitHub emails about failed runs as well
}

const modes = { daily, check, describe, test, delete: deletePost };
if (!modes[mode]) {
  console.error(`Unknown mode "${mode}". Use one of: ${Object.keys(modes).join(', ')}`);
  process.exit(2);
}
modes[mode]().catch(reportFailure);
