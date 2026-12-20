import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Problem, checkColumns, checkEntries, notionProblem, slackProblem } from '../src/problems.mjs';
import { loadEntries } from '../src/notion.mjs';
import { parseMessageLink, slackClient } from '../src/slack.mjs';

const props = { name: { type: 'title' }, Birthday: { type: 'date' }, Email: { type: 'email' } };
const cols = { nameProp: 'name', birthdayProp: 'Birthday', emailProp: 'Email' };

test('columns that are all there give no problem and no warning', () => {
  assert.deepEqual(checkColumns(props, cols, { NOTION_EMAIL_PROPERTY: 'Email' }), []);
});

test('a renamed name or birthday column is a problem that lists the columns and the fix', () => {
  const renamed = { Naam: { type: 'title' }, Birthday: { type: 'date' } };
  assert.throws(() => checkColumns(renamed, cols, {}), (p) =>
    p instanceof Problem && /"name" is gone/.test(p.message) && /"Naam" \(title\)/.test(p.fix) && /NOTION_NAME_PROPERTY/.test(p.fix));
  const noBirthday = { name: { type: 'title' }, Verjaardag: { type: 'date' } };
  assert.throws(() => checkColumns(noBirthday, cols, {}), (p) => /"Birthday" is gone/.test(p.message) && /NOTION_BIRTHDAY_PROPERTY/.test(p.fix));
  const wrongType = { name: { type: 'title' }, Birthday: { type: 'checkbox' } };
  assert.throws(() => checkColumns(wrongType, cols, {}), (p) => /checkbox column/.test(p.message));
});

test('a missing email column only warns', () => {
  const noEmail = { name: { type: 'title' }, Birthday: { type: 'date' } };
  const [warning] = checkColumns(noEmail, { ...cols, emailProp: 'Email' }, { NOTION_EMAIL_PROPERTY: 'Email' });
  assert.match(warning, /"Email" is gone.*by name only/);
});

test('no entries, or no readable birthdays at all, is a problem', () => {
  assert.throws(() => checkEntries([], 'Birthday'), /no entries/);
  assert.throws(() => checkEntries([{ name: 'A', birthday: null }], 'Birthday'), /None of the 1 entries/);
  checkEntries([{ name: 'A', birthday: { month: 1, day: 2 } }, { name: 'B', birthday: null }], 'Birthday');
});

test('Notion and Slack errors get a fix, and Slack auth errors are not sent through Slack', () => {
  assert.match(notionProblem(401, 'unauthorized').fix, /NOTION_TOKEN/);
  assert.match(notionProblem(404, 'object_not_found').fix, /Connections/);
  const auth = slackProblem('token_revoked');
  assert.equal(auth.canDm, false);
  assert.match(auth.fix, /SLACK_BOT_TOKEN/);
  assert.match(slackProblem('missing_scope', 'users:read.email').message, /users:read\.email/);
  assert.equal(slackProblem('channel_not_found').canDm, true);
});

function fakeFetch(responses) {
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(url);
    const [status, body] = responses.shift();
    return { ok: status >= 200 && status < 300, status, headers: new Map(), json: async () => body };
  };
  return calls;
}

test('a rejected Notion token becomes a Problem', async () => {
  fakeFetch([[401, { code: 'unauthorized' }]]);
  await assert.rejects(loadEntries('t', 'id', { wait: async () => {} }), (p) => p instanceof Problem && /401/.test(p.message));
});

test('Notion server errors are retried', async () => {
  const calls = fakeFetch([
    [503, {}],
    [200, { data_sources: [] }], // a database without data: "no entries"
  ]);
  await assert.rejects(loadEntries('t', 'id', { wait: async () => {} }), /no entries/);
  assert.equal(calls.length, 2);
});

const source = (properties) => [200, { properties }];
const members = { name: { type: 'title' }, Birthday: { type: 'date' } };
const contracts = { Opdrachtgever: { type: 'title' }, Einddatum: { type: 'date' } };
const row = [200, { results: [{ properties: { name: { type: 'title', title: [{ plain_text: 'Anna' }] }, Birthday: { type: 'date', date: { start: '1990-03-12' } } } }], has_more: false }];

test('other databases on the members page are skipped', async () => {
  process.env.NOTION_NAME_PROPERTY = 'name';
  process.env.NOTION_BIRTHDAY_PROPERTY = 'Birthday';
  fakeFetch([[200, { data_sources: [{ id: 'a' }, { id: 'b' }] }], source(contracts), source(members), row]);
  const { entries, report } = await loadEntries('t', 'id', { wait: async () => {} });
  assert.deepEqual(entries.map((e) => e.name), ['Anna']);
  assert.equal(report.skipped.length, 1);
});

test('with a members database on the page, other tables and lines are ignored', async () => {
  process.env.NOTION_NAME_PROPERTY = 'name';
  process.env.NOTION_BIRTHDAY_PROPERTY = 'Birthday';
  const table = { id: 't', type: 'table', table: { table_width: 2, has_column_header: false }, has_children: true };
  fakeFetch([
    [404, { code: 'object_not_found' }], // not a database
    [200, { object: 'page' }],
    [200, { results: [{ id: 'db', type: 'child_database', has_children: false }, table], has_more: false }],
    [200, { data_sources: [{ id: 'a' }] }], source(members), row,
    [200, { results: [{ table_row: { cells: [[{ plain_text: 'Oud Lid' }], [{ plain_text: '1 januari 1970' }]] } }], has_more: false }],
  ]);
  const { entries, report } = await loadEntries('t', 'page', { wait: async () => {} });
  assert.deepEqual(entries.map((e) => e.name), ['Anna']);
  assert.equal(report.ignoredOutsideDatabase, 1);
});

test('when no database has the members columns, each one is listed with its fix', async () => {
  fakeFetch([[200, { data_sources: [{ id: 'a' }, { id: 'b' }] }], source(contracts), source({ Naam: { type: 'title' }, Birthday: { type: 'date' } })]);
  await assert.rejects(loadEntries('t', 'id', { wait: async () => {} }), (p) =>
    p instanceof Problem && /None of the 2/.test(p.message) && /Database 2: .*"Naam" \(title\)/.test(p.fix));
  delete process.env.NOTION_NAME_PROPERTY;
  delete process.env.NOTION_BIRTHDAY_PROPERTY;
});

test('Slack errors become a Problem after retrying rate limits', async () => {
  fakeFetch([[429, { ok: false, error: 'ratelimited' }], [200, { ok: false, error: 'invalid_auth' }]]);
  const call = slackClient('t', { wait: async () => {} });
  await assert.rejects(call('users.list'), (p) => p instanceof Problem && p.canDm === false);
});

test('a Slack message link gives the channel and timestamp to delete', () => {
  assert.deepEqual(parseMessageLink('https://x.slack.com/archives/C0ABC123/p1797771234567890'), { channel: 'C0ABC123', ts: '1797771234.567890' });
  assert.equal(parseMessageLink('https://example.com/nope'), null);
  assert.equal(parseMessageLink(undefined), null);
});
