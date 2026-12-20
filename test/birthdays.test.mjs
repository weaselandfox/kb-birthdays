import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  birthdayMessage, findDate, isBirthdayOn, isPostingTime, matchMembers, nowInZone, parseBirthday, parseLine,
} from '../src/birthdays.mjs';
import { pickColumns, rowsToEntries, tableToEntries } from '../src/notion.mjs';

// All names and dates below are made up.

test('reads the usual date formats, day before month', () => {
  const cases = {
    '1985-03-12': [3, 12],
    '1985-03-12T00:00:00.000+01:00': [3, 12],
    '12-03-1985': [3, 12],
    '12/3/85': [3, 12],
    '12.03': [3, 12],
    '12 maart 1985': [3, 12],
    '12 mrt.': [3, 12],
    '3 October': [10, 3],
    'October 3rd, 1990': [10, 3],
    '1 mei': [5, 1],
    '29-02-2000': [2, 29],
  };
  for (const [text, [month, day]] of Object.entries(cases)) {
    assert.deepEqual(parseBirthday(text), { month, day }, text);
  }
});

test('rejects things that are not dates', () => {
  for (const text of ['', 'Jan de Vries', '31-02', '13-13-1990', 'kamer 12', '06 12345678']) {
    assert.equal(parseBirthday(text), null, text);
  }
});

test('splits a line into name and birthday', () => {
  assert.deepEqual(parseLine('Jan de Vries - 12 maart 1985'), { name: 'Jan de Vries', birthday: { month: 3, day: 12 } });
  assert.deepEqual(parseLine('• Émilie Bakker: 03-10'), { name: 'Émilie Bakker', birthday: { month: 10, day: 3 } });
  assert.deepEqual(parseLine('12/3 Piet Jansen'), { name: 'Piet Jansen', birthday: { month: 3, day: 12 } });
  assert.equal(parseLine('Leden'), null);
  assert.equal(parseLine('12-03-1985'), null);
});

test('birthday today, with 29 February on the 28th in other years', () => {
  assert.ok(isBirthdayOn({ month: 3, day: 12 }, { year: 2027, month: 3, day: 12 }));
  assert.ok(!isBirthdayOn({ month: 3, day: 12 }, { year: 2027, month: 3, day: 13 }));
  assert.ok(isBirthdayOn({ month: 2, day: 29 }, { year: 2027, month: 2, day: 28 }));
  assert.ok(!isBirthdayOn({ month: 2, day: 29 }, { year: 2028, month: 2, day: 28 }));
  assert.ok(isBirthdayOn({ month: 2, day: 29 }, { year: 2028, month: 2, day: 29 }));
  assert.ok(!isBirthdayOn(null, { year: 2028, month: 2, day: 29 }));
});

test('Amsterdam time and when scheduled runs may post', () => {
  const winter = nowInZone(new Date('2027-01-15T07:05:00Z'));
  assert.deepEqual([winter.month, winter.day, winter.hour, winter.offsetHours], [1, 15, 8, 1]);
  const summer = nowInZone(new Date('2027-07-15T06:05:00Z'));
  assert.deepEqual([summer.hour, summer.offsetHours], [8, 2]);
  const lateNight = nowInZone(new Date('2027-07-15T23:30:00Z'));
  assert.deepEqual([lateNight.day, lateNight.hour], [16, 1]);

  assert.ok(isPostingTime(winter) && isPostingTime(summer));
  assert.ok(!isPostingTime(nowInZone(new Date('2027-01-15T06:05:00Z')))); // 07:05 in winter
  assert.ok(isPostingTime(nowInZone(new Date('2027-01-15T13:12:00Z')))); // a run GitHub started late
  assert.ok(!isPostingTime(lateNight));
});

test('matches entries to Slack members, only when unambiguous', () => {
  const users = [
    { id: 'U1', names: ['Jan de Vries', 'jan'] },
    { id: 'U2', names: ['Émilie Bakker'] },
    { id: 'U3', names: ['Piet Jansen'] },
    { id: 'U4', names: ['Piet Jansen-Smit'] },
    { id: 'U5', names: ['Kees'] },
  ];
  const entries = [
    { name: 'jan de vries' },       // exact, case-insensitive
    { name: 'Emilie Bakker' },      // accents
    { name: 'Piet Jansen' },        // exact beats the looser Jansen-Smit match
    { name: 'Jan Pieter de Vries' },// first and last name; U1 only
    { name: 'Kees' },               // single name, exact
    { name: 'Anna Smit' },          // nobody
  ];
  const { byEntry, unmatchedEntries, usersWithoutEntry } = matchMembers(entries, users);
  assert.deepEqual([...byEntry.entries()], [[0, 'U1'], [1, 'U2'], [2, 'U3'], [3, 'U1'], [4, 'U5']]);
  assert.deepEqual(unmatchedEntries.map((e) => e.name), ['Anna Smit']);
  assert.deepEqual(usersWithoutEntry.map((u) => u.id), ['U4']);
});

test('email matches first, names are the fallback', () => {
  const users = [
    { id: 'U1', email: 'Jan@Example.com', names: ['jdv'] },
    { id: 'U2', names: ['Anna Smit'] },
  ];
  const entries = [
    { name: 'Jan de Vries', email: 'jan@example.com' }, // name differs, email matches
    { name: 'Anna Smit', email: 'other@example.com' },  // email unknown in Slack, name matches
    { name: 'Kees', email: '' },
  ];
  const { byEntry, unmatchedEntries } = matchMembers(entries, users);
  assert.deepEqual([...byEntry.entries()], [[0, 'U1'], [1, 'U2']]);
  assert.deepEqual(unmatchedEntries.map((e) => e.name), ['Kees']);
});

test('a single first name does not match a full name loosely', () => {
  const { byEntry } = matchMembers([{ name: 'Jan' }], [{ id: 'U1', names: ['Jan de Vries'] }]);
  assert.equal(byEntry.size, 0);
});

test('message joins names in Dutch, singular and plural', () => {
  assert.equal(birthdayMessage(['<@U1>']), 'Yo, <@U1> schijnt vandaag jarig te zijn. Doe eens lief en feliciteer een beetje!');
  assert.equal(birthdayMessage(['<@U1>', 'Anna']), 'Yo, <@U1> en Anna schijnen vandaag jarig te zijn. Doe eens lief en feliciteer een beetje!');
  assert.equal(birthdayMessage(['A', 'B', 'C'], '{names} {schijnt} jarig'), 'A, B en C schijnen jarig');
});

test('picks the name and birthday columns of a database', () => {
  const props = {
    Naam: { type: 'title' }, Email: { type: 'email' }, Lid_sinds: { type: 'date' }, Geboortedatum: { type: 'date' },
  };
  assert.deepEqual(pickColumns(props, {}), { nameProp: 'Naam', birthdayProp: 'Geboortedatum', emailProp: 'Email' });
  assert.deepEqual(pickColumns({ Name: { type: 'title' }, Datum: { type: 'date' } }, {}), { nameProp: 'Name', birthdayProp: 'Datum', emailProp: null });
  assert.deepEqual(pickColumns({ Name: { type: 'title' }, Verjaardag: { type: 'rich_text' } }, {}), { nameProp: 'Name', birthdayProp: 'Verjaardag', emailProp: null });
  assert.deepEqual(pickColumns({ Name: { type: 'title' }, A: { type: 'date' }, B: { type: 'date' } }, {}), { nameProp: 'Name', birthdayProp: null, emailProp: null });
  assert.equal(pickColumns(props, { NOTION_BIRTHDAY_PROPERTY: 'Lid_sinds' }).birthdayProp, 'Lid_sinds');
});

const rt = (s) => [{ plain_text: s }];

test('reads database rows', () => {
  const rows = [
    { properties: { Naam: { type: 'title', title: rt('Jan de Vries') }, Geb: { type: 'date', date: { start: '1985-03-12' } }, Mail: { type: 'email', email: 'jan@example.com' } } },
    { properties: { Naam: { type: 'title', title: rt('Anna Smit') }, Geb: { type: 'date', date: null } } },
    { properties: { Naam: { type: 'title', title: [] }, Geb: { type: 'date', date: { start: '1990-01-01' } } } },
  ];
  assert.deepEqual(rowsToEntries(rows, { nameProp: 'naam', birthdayProp: 'GEB', emailProp: 'mail' }), [
    { name: 'Jan de Vries', birthday: { month: 3, day: 12 }, email: 'jan@example.com' },
    { name: 'Anna Smit', birthday: null },
  ]);
});

test('reads tables with and without a header', () => {
  const row = (...cells) => ({ table_row: { cells: cells.map(rt) } });
  assert.deepEqual(tableToEntries([row('Naam', 'Telefoon', 'Verjaardag'), row('Jan de Vries', '0612345678', '12-03')], true), [
    { name: 'Jan de Vries', birthday: { month: 3, day: 12 } },
  ]);
  assert.deepEqual(tableToEntries([row('3 oktober', 'Anna Smit')], false), [
    { name: 'Anna Smit', birthday: { month: 10, day: 3 } },
  ]);
});

test('findDate reports where the date is', () => {
  assert.deepEqual(findDate('Jan - 12-03'), { month: 3, day: 12, index: 6, length: 5 });
});
