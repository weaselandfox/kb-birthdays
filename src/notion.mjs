// Reads the members' birthdays from Notion. The page may be a database, or a page holding a
// database, a table or plain lines ("Name - 12 March 1985"). Nothing here logs member data.
import { parseBirthday, parseLine } from './birthdays.mjs';
import { Problem, checkColumns, checkEntries, notionProblem } from './problems.mjs';

const API = 'https://api.notion.com/v1';
const VERSION = '2025-09-03';
const BIRTHDAY_NAME = /geboort|verjaar|jarig|birth|bday/i;
const NAME_NAME = /^(naam|name|lid|member)$/i;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Retries rate limits and server errors (3 tries); other errors carry status and code.
export function notionClient(token, { wait = sleep } = {}) {
  return async function call(method, path, body) {
    for (let attempt = 1; ; attempt++) {
      let res;
      let json = {};
      try {
        res = await fetch(`${API}${path}`, {
          method,
          headers: {
            Authorization: `Bearer ${token}`,
            'Notion-Version': VERSION,
            'Content-Type': 'application/json',
          },
          body: body ? JSON.stringify(body) : undefined,
        });
        json = await res.json().catch(() => ({}));
      } catch {
        res = { ok: false, status: 0 }; // network error
      }
      if (res.ok) return json;
      const retryable = res.status === 0 || res.status === 429 || res.status >= 500;
      if (retryable && attempt < 3) {
        await wait(1000 * (Number(res.headers?.get?.('retry-after')) || 5 * attempt));
        continue;
      }
      const err = new Error(`Notion ${method} ${path.split('?')[0]} failed: ${res.status} ${json.code ?? ''}`);
      err.status = res.status;
      err.code = json.code ?? '';
      throw err;
    }
  };
}

const plain = (richText) => (richText ?? []).map((t) => t.plain_text).join('').trim();

function propertyText(prop) {
  if (!prop) return '';
  switch (prop.type) {
    case 'title': return plain(prop.title);
    case 'rich_text': return plain(prop.rich_text);
    case 'date': return prop.date?.start ?? '';
    case 'formula': return prop.formula?.string ?? prop.formula?.date?.start ?? '';
    case 'select': return prop.select?.name ?? '';
    case 'email': return prop.email ?? '';
    default: return '';
  }
}

// Picks the name and birthday columns of a database. Overrides: NOTION_NAME_PROPERTY,
// NOTION_BIRTHDAY_PROPERTY. Returns { nameProp, birthdayProp } (birthdayProp may be null).
export function pickColumns(properties, env = process.env) {
  const props = Object.entries(properties).map(([name, p]) => ({ name, type: p.type }));
  const nameProp = env.NOTION_NAME_PROPERTY || props.find((p) => p.type === 'title')?.name;
  const emails = props.filter((p) => p.type === 'email');
  const emailProp = env.NOTION_EMAIL_PROPERTY || (emails.length === 1 ? emails[0].name : null);
  if (env.NOTION_BIRTHDAY_PROPERTY) return { nameProp, birthdayProp: env.NOTION_BIRTHDAY_PROPERTY, emailProp };
  const dates = props.filter((p) => p.type === 'date');
  const textish = props.filter((p) => ['rich_text', 'formula'].includes(p.type));
  const birthdayProp =
    dates.find((p) => BIRTHDAY_NAME.test(p.name))?.name ??
    (dates.length === 1 ? dates[0].name : undefined) ??
    textish.find((p) => BIRTHDAY_NAME.test(p.name))?.name ??
    null;
  return { nameProp, birthdayProp, emailProp };
}

// Property names are matched ignoring case, so "name" finds "Name" too.
function property(row, name) {
  if (!name || !row.properties) return undefined;
  if (name in row.properties) return row.properties[name];
  const key = Object.keys(row.properties).find((k) => k.toLowerCase() === name.toLowerCase());
  return key ? row.properties[key] : undefined;
}

export function rowsToEntries(rows, { nameProp, birthdayProp, emailProp }) {
  return rows
    .map((row) => {
      const name = propertyText(property(row, nameProp));
      const birthday = birthdayProp ? parseBirthday(propertyText(property(row, birthdayProp))) : null;
      const email = emailProp ? propertyText(property(row, emailProp)) : '';
      return email ? { name, birthday, email } : { name, birthday };
    })
    .filter((e) => e.name);
}

// Table rows: by header when there is one, else the first cell that reads as a date is the
// birthday and the first other non-empty cell is the name.
export function tableToEntries(rows, hasHeader) {
  const cells = rows.map((r) => r.table_row.cells.map(plain));
  let body = cells;
  let nameCol = -1;
  let dateCol = -1;
  if (hasHeader && cells.length) {
    const header = cells[0];
    body = cells.slice(1);
    dateCol = header.findIndex((h) => BIRTHDAY_NAME.test(h));
    nameCol = header.findIndex((h) => NAME_NAME.test(h.trim()));
  }
  return body
    .map((row) => {
      const d = dateCol >= 0 ? dateCol : row.findIndex((c) => parseBirthday(c));
      const n = nameCol >= 0 ? nameCol : row.findIndex((c, i) => i !== d && c);
      return { name: row[n] ?? '', birthday: d >= 0 ? parseBirthday(row[d]) : null };
    })
    .filter((e) => e.name);
}

async function allPages(call, method, path, body = {}) {
  const results = [];
  let cursor;
  do {
    const page = method === 'GET'
      ? await call('GET', `${path}${path.includes('?') ? '&' : '?'}page_size=100${cursor ? `&start_cursor=${cursor}` : ''}`)
      : await call('POST', path, { ...body, page_size: 100, ...(cursor ? { start_cursor: cursor } : {}) });
    results.push(...page.results);
    cursor = page.has_more ? page.next_cursor : undefined;
  } while (cursor);
  return results;
}

async function readDatabase(call, databaseId, report) {
  const db = await call('GET', `/databases/${databaseId}`);
  const entries = [];
  for (const ds of db.data_sources ?? []) {
    const source = await call('GET', `/data_sources/${ds.id}`);
    const columns = pickColumns(source.properties);
    // Names of databases and their sources are structure, not member data: they show which
    // source the bot reads (describe mode).
    const seen = { kind: 'database', database: plain(db.title ?? []), source: ds.name ?? '' };
    // A page can hold other databases too: skip those without the members' columns.
    let warnings;
    try {
      warnings = checkColumns(source.properties, columns);
    } catch (problem) {
      if (!(problem instanceof Problem)) throw problem;
      report.skipped.push(problem);
      report.sources.push({ ...seen, used: false, reason: problem.message });
      continue;
    }
    report.warnings.push(...warnings);
    report.birthdayProp = columns.birthdayProp;
    const rows = await allPages(call, 'POST', `/data_sources/${ds.id}/query`);
    report.sources.push({
      ...seen,
      used: true,
      rows: rows.length,
      properties: Object.entries(source.properties).map(([name, p]) => `${name} (${p.type})`),
      ...columns,
    });
    entries.push(...rowsToEntries(rows, columns).map((e) => ({ ...e, fromDatabase: true })));
  }
  return entries;
}

const TEXT_BLOCKS = ['paragraph', 'bulleted_list_item', 'numbered_list_item', 'to_do', 'toggle', 'quote', 'callout'];

async function readBlocks(call, blockId, report, depth = 0) {
  const entries = [];
  const blocks = await allPages(call, 'GET', `/blocks/${blockId}/children`);
  for (const block of blocks) {
    report.blockTypes[block.type] = (report.blockTypes[block.type] ?? 0) + 1;
    if (block.type === 'child_database') {
      entries.push(...(await readDatabase(call, block.id, report)));
    } else if (block.type === 'table') {
      const rows = await allPages(call, 'GET', `/blocks/${block.id}/children`);
      report.sources.push({ kind: 'table', columns: block.table.table_width, header: block.table.has_column_header });
      entries.push(...tableToEntries(rows, block.table.has_column_header));
    } else {
      if (TEXT_BLOCKS.includes(block.type)) {
        const text = plain(block[block.type].rich_text);
        for (const line of text.split('\n')) {
          const entry = parseLine(line);
          if (entry) entries.push(entry);
          else if (line.trim()) report.unreadableLines += 1;
        }
      }
      if (block.has_children && depth < 3 && block.type !== 'child_page') {
        entries.push(...(await readBlocks(call, block.id, report, depth + 1)));
      }
    }
  }
  return entries;
}

// Returns { entries: [{ name, birthday: {month, day} | null }], report } where report holds
// only structure (source kind, column names and types, counts), never member data.
// Throws a Problem (problems.mjs) with a suggested fix when Notion fails or the data looks wrong.
export async function loadEntries(token, id, options) {
  const call = notionClient(token, options);
  const report = { root: null, sources: [], skipped: [], blockTypes: {}, unreadableLines: 0, warnings: [] };
  try {
    let entries;
    try {
      entries = await readDatabase(call, id, report);
      report.root = 'database';
    } catch (err) {
      if (err.status !== 404 && err.status !== 400) throw err;
      await call('GET', `/pages/${id}`);
      report.root = 'page';
      entries = await readBlocks(call, id, report);
    }
    // A members database wins: tables and loose lines on the same page (other lists, such
    // as former members) are then ignored.
    if (entries.some((e) => e.fromDatabase)) {
      report.ignoredOutsideDatabase = entries.filter((e) => !e.fromDatabase).length;
      entries = entries.filter((e) => e.fromDatabase);
    }
    if (!entries.length && report.skipped.length) throw noMembersDatabase(report.skipped);
    checkEntries(entries, report.birthdayProp);
    return { entries, report };
  } catch (err) {
    throw err.status !== undefined ? notionProblem(err.status, err.code) : err;
  }
}

// None of the databases has the members' columns: one database gets its own fix; several are
// listed, so the maintainer sees which one lost a column.
function noMembersDatabase(skipped) {
  if (skipped.length === 1) return skipped[0];
  return new Problem(
    `None of the ${skipped.length} Notion databases on the members page has the name and birthday columns the bot looks for.`,
    skipped.map((p, i) => `Database ${i + 1}: ${p.message} ${p.fix}`).join(' '),
  );
}
