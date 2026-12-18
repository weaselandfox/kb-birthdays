// Pure logic: reading dates, "is it today", matching names to Slack members, the message.
// Nothing here logs; callers decide what may be printed (counts only, never names or dates).

const MONTHS = {
  jan: 1, januari: 1, january: 1,
  feb: 2, februari: 2, february: 2,
  mrt: 3, maart: 3, mar: 3, march: 3,
  apr: 4, april: 4,
  mei: 5, may: 5,
  jun: 6, juni: 6, june: 6,
  jul: 7, juli: 7, july: 7,
  aug: 8, augustus: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  okt: 10, oct: 10, oktober: 10, october: 10,
  nov: 11, november: 11,
  dec: 12, december: 12,
};
const DAYS_IN_MONTH = [0, 31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

function valid(month, day) {
  return month >= 1 && month <= 12 && day >= 1 && day <= DAYS_IN_MONTH[month];
}

function monthNumber(word) {
  return MONTHS[word.toLowerCase().replace(/\.$/, '')] ?? null;
}

// Finds the first birthday-like date in a piece of text. Day comes before month in numeric
// dates (Dutch order), except in ISO dates (YYYY-MM-DD, which is also what Notion's date
// properties give). Returns { month, day, index, length } or null.
export function findDate(text) {
  if (!text) return null;
  const candidates = [];
  const iso = /\b(\d{4})-(\d{1,2})-(\d{1,2})/.exec(text);
  if (iso) candidates.push({ month: +iso[2], day: +iso[3], index: iso.index, length: iso[0].length });
  const numeric = /\b(\d{1,2})[-/.](\d{1,2})(?:[-/.](\d{2}|\d{4}))?\b/.exec(text);
  if (numeric) candidates.push({ month: +numeric[2], day: +numeric[1], index: numeric.index, length: numeric[0].length });
  const dayMonth = /\b(\d{1,2})(?:st|nd|rd|th|e)?\s+([A-Za-z]{3,9}\.?)(?:\s+(\d{4}))?/g;
  for (let m; (m = dayMonth.exec(text)); ) {
    const month = monthNumber(m[2]);
    if (month) { candidates.push({ month, day: +m[1], index: m.index, length: m[0].length }); break; }
  }
  const monthDay = /\b([A-Za-z]{3,9}\.?)\s+(\d{1,2})(?:st|nd|rd|th)?\b(?:,?\s+(\d{4}))?/g;
  for (let m; (m = monthDay.exec(text)); ) {
    const month = monthNumber(m[1]);
    if (month) { candidates.push({ month, day: +m[2], index: m.index, length: m[0].length }); break; }
  }
  const ok = candidates.filter((c) => valid(c.month, c.day)).sort((a, b) => a.index - b.index);
  return ok[0] ?? null;
}

export function parseBirthday(text) {
  const found = findDate(text);
  return found ? { month: found.month, day: found.day } : null;
}

// A line like "Jan de Vries - 12 maart 1985": the date, and the rest as the name.
export function parseLine(line) {
  const found = findDate(line);
  if (!found) return null;
  const name = (line.slice(0, found.index) + ' ' + line.slice(found.index + found.length))
    .replace(/[\s:;,|–—-]+$/u, '')
    .replace(/^[\s:;,|–—•*-]+/u, '')
    .replace(/\s*[(][^)]*[)]\s*$/, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!name) return null;
  return { name, birthday: { month: found.month, day: found.day } };
}

const isLeap = (y) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;

// Today's date and hour in a time zone, plus that zone's UTC offset in hours.
export function nowInZone(date = new Date(), timeZone = 'Europe/Amsterdam') {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone, year: 'numeric', month: 'numeric', day: 'numeric',
      hour: 'numeric', minute: 'numeric', hourCycle: 'h23',
    }).formatToParts(date).map((p) => [p.type, p.value]),
  );
  const local = { year: +parts.year, month: +parts.month, day: +parts.day, hour: +parts.hour, minute: +parts.minute };
  const asUtc = Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute);
  const offsetHours = Math.round((asUtc - Math.floor(date.getTime() / 60000) * 60000) / 3600000);
  return { ...local, offsetHours };
}

// 29 February birthdays are celebrated on 28 February in other years.
export function isBirthdayOn(birthday, today) {
  if (!birthday) return false;
  if (birthday.month === today.month && birthday.day === today.day) return true;
  return birthday.month === 2 && birthday.day === 29 && today.month === 2 && today.day === 28 && !isLeap(today.year);
}

export function normalizeName(s) {
  return (s ?? '')
    .normalize('NFD').replace(/\p{Diacritic}/gu, '')
    .toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

const tokens = (s) => normalizeName(s).split(' ').filter(Boolean);
const subset = (a, b) => a.every((t) => b.includes(t));

function nameMatches(entryName, slackName) {
  const e = tokens(entryName);
  const s = tokens(slackName);
  if (!e.length || !s.length) return false;
  if (e.join(' ') === s.join(' ')) return true;
  if (e.length >= 2 && s.length >= 2) {
    if (subset(e, s) || subset(s, e)) return true;
    if (e[0] === s[0] && e.at(-1) === s.at(-1)) return true; // middle names, tussenvoegsels
  }
  return false;
}

// entries: [{ name, email? }], users: [{ id, email?, names: [real name, display name, ...] }].
// Email first (Slack shares emails only with the users:read.email permission), then names: an
// entry matches a user when exactly one user fits; an exact full-name match wins over a looser
// one. Returns { byEntry: Map(entry index -> user id), unmatchedEntries, usersWithoutEntry }.
export function matchMembers(entries, users) {
  const byEntry = new Map();
  const unmatchedEntries = [];
  const email = (e) => (e ?? '').trim().toLowerCase();
  entries.forEach((entry, i) => {
    const byEmail = email(entry.email) ? users.filter((u) => email(u.email) === email(entry.email)) : [];
    if (byEmail.length === 1) return byEntry.set(i, byEmail[0].id);
    const exact = users.filter((u) => u.names.some((n) => normalizeName(n) === normalizeName(entry.name) && normalizeName(n)));
    const loose = exact.length ? exact : users.filter((u) => u.names.some((n) => nameMatches(entry.name, n)));
    if (loose.length === 1) byEntry.set(i, loose[0].id);
    else unmatchedEntries.push(entry);
  });
  const matchedIds = new Set(byEntry.values());
  const usersWithoutEntry = users.filter((u) => !matchedIds.has(u.id));
  return { byEntry, unmatchedEntries, usersWithoutEntry };
}

export function joinNames(names, and = 'en') {
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} ${and} ${names.at(-1)}`;
}

// {names} is replaced by the names ("A, B en C"); {schijnt} by "schijnt" or "schijnen".
export const DEFAULT_TEMPLATE = 'Yo, {names} {schijnt} vandaag jarig te zijn. Doe eens lief en feliciteer een beetje!';

export function birthdayMessage(names, template = DEFAULT_TEMPLATE) {
  return template
    .replace('{names}', joinNames(names))
    .replace('{schijnt}', names.length > 1 ? 'schijnen' : 'schijnt');
}

// Scheduled runs fire twice (06:05 and 07:05 UTC); only the one that is 08:xx in Amsterdam posts.
// `schedule` is the cron string GitHub passes as github.event.schedule.
export function isTheMorningRun(schedule, now, targetHour = 8) {
  const hour = Number(schedule.trim().split(/\s+/)[1]);
  return Number.isInteger(hour) && (hour + now.offsetHours) % 24 === targetHour;
}
