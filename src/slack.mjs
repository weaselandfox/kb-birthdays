// Minimal Slack Web API client for the bot token. Errors become a Problem with a suggested fix.
import { slackProblem } from './problems.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function slackClient(token, { wait = sleep } = {}) {
  return async function call(method, params = {}) {
    for (let attempt = 1; ; attempt++) {
      let res;
      let json;
      try {
        res = await fetch(`https://slack.com/api/${method}`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8',
          },
          body: new URLSearchParams(params),
        });
        json = await res.json().catch(() => ({ ok: false, error: `http_${res.status}` }));
      } catch {
        json = { ok: false, error: 'network_error' };
      }
      if (json.ok) return json;
      const retryable = res?.status === 429 || res?.status >= 500 || ['ratelimited', 'network_error', 'internal_error', 'service_unavailable'].includes(json.error);
      if (retryable && attempt < 3) {
        await wait(1000 * (Number(res?.headers?.get?.('retry-after')) || 5 * attempt));
        continue;
      }
      throw slackProblem(json.error, json.needed);
    }
  };
}

async function paged(call, method, params, key) {
  const out = [];
  let cursor;
  do {
    const page = await call(method, { ...params, limit: '200', ...(cursor ? { cursor } : {}) });
    out.push(...page[key]);
    cursor = page.response_metadata?.next_cursor || undefined;
  } while (cursor);
  return out;
}

// Active people (no bots, no deactivated accounts). Guests are flagged so the monthly check can
// leave them out of "members without a birthday".
export async function listPeople(call) {
  const members = await paged(call, 'users.list', {}, 'members');
  return members
    .filter((m) => !m.deleted && !m.is_bot && !m.is_app_user && m.id !== 'USLACKBOT')
    .map((m) => ({
      id: m.id,
      guest: Boolean(m.is_restricted || m.is_ultra_restricted),
      email: m.profile?.email, // only with the users:read.email permission
      label: m.profile?.real_name || m.real_name || m.profile?.display_name || m.name,
      names: [m.profile?.real_name, m.real_name, m.profile?.display_name, m.profile?.real_name_normalized]
        .filter(Boolean),
    }));
}

export async function generalChannel(call) {
  const channels = await paged(call, 'conversations.list', { types: 'public_channel', exclude_archived: 'true' }, 'channels');
  const general = channels.find((c) => c.is_general);
  if (!general) throw new Error('No #general channel found');
  return general.id;
}

export function post(call, channel, text) {
  return call('chat.postMessage', { channel, text, unfurl_links: 'false' });
}

// A Slack message link (…/archives/C0123/p1734700000123456) → { channel, ts }, or null.
export function parseMessageLink(link) {
  const m = /\/archives\/([A-Z0-9]+)\/p(\d{10})(\d{6})/.exec(link ?? '');
  return m ? { channel: m[1], ts: `${m[2]}.${m[3]}` } : null;
}

// The bot token can delete only messages the bot posted itself.
export function remove(call, { channel, ts }) {
  return call('chat.delete', { channel, ts });
}
