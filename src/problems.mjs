// Turns failures into a Problem: what went wrong, in plain words, and how to fix it. main.mjs sends
// it to the report user (the app's maintainer) by Slack DM and fails the run, so GitHub emails too.
// Problems may name columns, settings and error codes, never member data: logs can be public.

export class Problem extends Error {
  constructor(summary, fix, { canDm = true } = {}) {
    super(summary);
    this.fix = fix;
    this.canDm = canDm; // false when Slack itself is what fails
  }
}

const repo = () => process.env.GITHUB_REPOSITORY || 'weaselandfox/kb-birthdays';
const target = () => process.env.TARGET_ENV || 'kirk-blackbeard';
export const setSecret = (name) => `\`pbpaste | gh secret set ${name} -R ${repo()} --env ${target()}\``;
export const setSetting = (name, value) => `\`gh secret set ${name} -R ${repo()} --env ${target()} --body "${value}"\``;
export const setVariable = (name, value) => `\`gh variable set ${name} -R ${repo()} --env ${target()} --body "${value}"\``;

const rerun = () =>
  `then rerun it: GitHub → ${repo()} → Actions → Birthdays → Run workflow (target ${target()}).`;

export function notionProblem(status, code) {
  if (status === 401) {
    return new Problem(
      'Notion rejected the token (401): the connection was deleted or its token was refreshed.',
      `A workspace owner opens Notion → Settings → Connections → Develop or manage connections → Birthday Bot → Configuration, copies the API token, and you run ${setSecret('NOTION_TOKEN')} with it on the clipboard; ${rerun()}`,
    );
  }
  if (status === 403) {
    return new Problem(
      `The Notion connection isn't allowed to read the page (403 ${code}).`,
      `In the connection's settings (Notion → Settings → Connections → Birthday Bot), turn on "Read content"; ${rerun()}`,
    );
  }
  if (status === 404 || status === 400) {
    return new Problem(
      `Notion can't find the members page (${status} ${code}): the connection lost access, or the page was moved, replaced or deleted.`,
      `Open the members page in Notion → ••• → Connections → add "Birthday Bot". If it is a new page, store its ID (the 32 characters at the end of its link): ${setSetting('NOTION_PAGE_ID', '<page id>')}; ${rerun()}`,
    );
  }
  return new Problem(
    `Notion was unavailable (${status} ${code}), even after retrying.`,
    `Usually temporary (status: https://www.notion-status.com). ${rerun()[0].toUpperCase()}${rerun().slice(1)}`,
  );
}

const SLACK_AUTH = ['invalid_auth', 'not_authed', 'token_revoked', 'token_expired', 'account_inactive', 'no_permission'];

export function slackProblem(error, needed) {
  if (SLACK_AUTH.includes(error)) {
    return new Problem(
      `Slack rejected the bot token (${error}): the app was removed, reinstalled or not approved yet.`,
      `At https://api.slack.com/apps → Birthday Bot → Install App, (re)install the app or ask a workspace admin to approve it, copy the Bot User OAuth Token and run ${setSecret('SLACK_BOT_TOKEN')}; ${rerun()}`,
      { canDm: false },
    );
  }
  if (error === 'missing_scope') {
    return new Problem(
      `The Slack app is missing a permission (${needed ?? 'unknown'}).`,
      `At https://api.slack.com/apps → Birthday Bot → OAuth & Permissions → Bot Token Scopes, add ${needed ?? 'the permission'}, then reinstall the app (an admin may have to approve it again); ${rerun()}`,
    );
  }
  if (['channel_not_found', 'is_archived', 'not_in_channel', 'restricted_action'].includes(error)) {
    return new Problem(
      `Slack won't let the bot post in the channel (${error}).`,
      `Without SLACK_CHANNEL the bot posts in #general. If SLACK_CHANNEL points to a removed or archived channel, store another channel's ID (channel details → bottom): ${setSetting('SLACK_CHANNEL', 'C…')}, or delete it to use #general; ${rerun()}`,
    );
  }
  if (error === 'cant_delete_message') {
    return new Problem(
      "The bot can't delete that message: it can only delete messages it posted itself.",
      'Check the link points to a Birthday Bot message, or ask a workspace admin to delete it.',
    );
  }
  if (error === 'message_not_found') {
    return new Problem(
      'Slack found no message at that link (message_not_found): it is already deleted, or the link is wrong.',
      'In Slack, hover the message → ⋮ → Copy link, and run it again with that link.',
    );
  }
  if (error === 'user_not_found') {
    return new Problem(
      'The report user is unknown in this Slack workspace (user_not_found).',
      `Store the member ID of whoever should get these messages (Slack profile → ⋮ → Copy member ID): ${setSetting('SLACK_REPORT_USER', 'U…')}.`,
      { canDm: false },
    );
  }
  return new Problem(
    `Slack returned an error: ${error}.`,
    `Look it up at https://docs.slack.dev/reference/methods (search for "${error}"); ${rerun()}`,
  );
}

const describeColumns = (properties) =>
  Object.entries(properties).map(([name, p]) => `"${name}" (${p.type})`).join(', ') || 'none';

const findColumn = (properties, name) =>
  name && Object.keys(properties).find((k) => k.toLowerCase() === name.toLowerCase());

const READABLE_BIRTHDAY = ['date', 'rich_text', 'formula', 'title', 'select'];

// Checks the columns pickColumns chose against the database. Throws a Problem when the name or
// birthday column is missing; returns warnings for what only weakens the bot (the email column).
export function checkColumns(properties, { nameProp, birthdayProp, emailProp }, env = process.env) {
  const columns = describeColumns(properties);
  if (!findColumn(properties, nameProp)) {
    throw new Problem(
      `The name column "${nameProp ?? '(title)'}" is gone from the Notion members database.`,
      `Columns now: ${columns}. If it was renamed, store the new name: ${setVariable('NOTION_NAME_PROPERTY', '<column>')}; ${rerun()}`,
    );
  }
  if (!birthdayProp || !findColumn(properties, birthdayProp)) {
    throw new Problem(
      birthdayProp
        ? `The birthday column "${birthdayProp}" is gone from the Notion members database.`
        : 'No birthday column found in the Notion members database.',
      `Columns now: ${columns}. If it was renamed, store the new name: ${setVariable('NOTION_BIRTHDAY_PROPERTY', '<column>')}; ${rerun()}`,
    );
  }
  const type = properties[findColumn(properties, birthdayProp)].type;
  if (!READABLE_BIRTHDAY.includes(type)) {
    throw new Problem(
      `The birthday column "${birthdayProp}" is now a ${type} column, which the bot can't read.`,
      `Make it a date column (or text with dates like 12-03-1985) in Notion, or point the bot to another column: ${setVariable('NOTION_BIRTHDAY_PROPERTY', '<column>')}; ${rerun()}`,
    );
  }
  const warnings = [];
  if (env.NOTION_EMAIL_PROPERTY && !findColumn(properties, env.NOTION_EMAIL_PROPERTY)) {
    warnings.push(
      `The email column "${env.NOTION_EMAIL_PROPERTY}" is gone, so members are matched to Slack by name only. Columns now: ${columns}. If it was renamed: ${setVariable('NOTION_EMAIL_PROPERTY', '<column>')}.`,
    );
  } else if (!emailProp) {
    warnings.push('No email column found, so members are matched to Slack by name only.');
  }
  return warnings;
}

// After reading: nothing at all, or no readable birthday at all, means something changed.
export function checkEntries(entries, birthdayProp) {
  if (!entries.length) {
    throw new Problem(
      'The Notion members database has no entries the bot can read (no names found).',
      `Check that the page still lists the members and that NOTION_NAME_PROPERTY names the right column; ${rerun()}`,
    );
  }
  if (!entries.some((e) => e.birthday)) {
    throw new Problem(
      `None of the ${entries.length} entries has a readable birthday in "${birthdayProp ?? 'the birthday column'}".`,
      `Check that the column holds dates (a date column, or text like 12-03-1985 or 12 maart), or point the bot to the right column: ${setVariable('NOTION_BIRTHDAY_PROPERTY', '<column>')}; ${rerun()}`,
    );
  }
}

export function setupProblem(missing) {
  const fixes = missing.map((name) =>
    ['NOTION_TOKEN', 'SLACK_BOT_TOKEN'].includes(name) ? setSecret(name) : setSetting(name, '<value>'),
  );
  return new Problem(`The bot isn't fully set up: ${missing.join(', ')} missing.`, `Run ${fixes.join(' and ')} (see the README).`);
}
